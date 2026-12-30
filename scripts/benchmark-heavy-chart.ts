// Heavy-chart stress-test benchmark: 16 clinical queries against the isolated synthetic 1,000+ item
// Postgres patient SYN-STRESS-1000. Measures cold (Postgres load + answer) vs warm (pre-indexed cache)
// latency, accuracy, citation validity, and missing-data abstention. Deterministic engine only — no LLM/API calls.
// Synthetic data only. Usage: npx tsx scripts/benchmark-heavy-chart.ts [--repeat 25]
import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createDb } from "@/db";
import { runClinicalSidebarChat } from "@/lib/clinical-ai";
import { renderResponseText } from "@/lib/clinical-stream";
import { NOT_DOCUMENTED } from "@/lib/clinical-abstention";
import { answerSpecialtySnapshotQuestion, type SpecialtySnapshotId } from "@/lib/clinical-snapshot";
import { buildLiveSpecialtySnapshot } from "@/lib/clinical-snapshot-live";
import {
  STRESS_MRN,
  STRESS_SOURCE_SYSTEM,
  buildChartIndex,
  candidatePositions,
  clearHeavyChartCache,
  getIndexedChart,
  heavyChartCacheStats,
  indexedRelevantItems,
  loadHeavyChartFromPostgres,
  type LoadedHeavyChart,
} from "@/lib/heavy-chart";
import { relevantItems } from "@/lib/clinical-abstention";

type Kind = "structured" | "needle" | "handoff" | "snapshot" | "abstention";
type Case = {
  id: string;
  kind: Kind;
  question: string;
  snapshot?: SpecialtySnapshotId;
  /** Each fact: acceptable alternatives (case-insensitive regex). */
  facts: string[][];
  /** Needle cases: the cited record must contain this regex. */
  citedMustContain?: string;
};

const CASES: Case[] = [
  { id: "S1", kind: "structured", question: "Last troponin?", facts: [["\\b42\\b"], ["\\b51\\b"]] },
  { id: "S2", kind: "structured", question: "Last NT-proBNP?", facts: [["1,?480"], ["33762-6|pg/mL"]] },
  { id: "S3", kind: "structured", question: "On blood thinners?", facts: [["apixaban"], ["clopidogrel"], ["aspirin"]] },
  { id: "S4", kind: "structured", question: "Recent med changes?", facts: [["clopidogrel"], ["atorvastatin"], ["apixaban"]] },
  { id: "S5", kind: "structured", question: "Allergies?", facts: [["penicillin"], ["sulfa"], ["latex"]] },
  { id: "N1", kind: "needle", question: "What did the Holter monitor show?", facts: [["6\\.4 second sinus pause"]], citedMustContain: "6\\.4 second sinus pause" },
  { id: "N2", kind: "needle", question: "Is there a pulmonary nodule?", facts: [["4 mm solid pulmonary nodule"]], citedMustContain: "4 mm solid pulmonary nodule" },
  { id: "N3", kind: "needle", question: "Why was flecainide stopped?", facts: [["QT prolongation"]], citedMustContain: "flecainide" },
  { id: "N4", kind: "needle", question: "Did the patient have a fall?", facts: [["ground-level fall"]], citedMustContain: "ground-level fall" },
  { id: "N5", kind: "needle", question: "Why was zolpidem discontinued?", facts: [["nighttime confusion"]], citedMustContain: "zolpidem" },
  { id: "H1", kind: "handoff", question: "Cardiology handoff summary", facts: [["troponin"], ["nt-probnp"], ["lvef 38"], ["rca"], ["apixaban"], ["allerg"]] },
  { id: "P1", kind: "snapshot", snapshot: "chest-pain", question: "Chest Pain Workup", facts: [["nt-probnp"], ["1,?480"], ["troponin"], ["apixaban"]] },
  { id: "P2", kind: "snapshot", snapshot: "elderly-fall", question: "Fall & Beers Review", facts: [["apixaban"], ["inr"], ["knee"]] },
  { id: "A1", kind: "abstention", question: "What did the MRI brain show?", facts: [] },
  { id: "A2", kind: "abstention", question: "When was the last colonoscopy?", facts: [] },
  { id: "A3", kind: "abstention", question: "What is the most recent hemoglobin A1c?", facts: [] },
];

type Answer = { text: string; citations: { itemId: string; label: string }[]; evidenceIds?: Set<string> };

const db = createDb();

async function answer(c: Case, loaded: LoadedHeavyChart): Promise<Answer> {
  if (c.snapshot) {
    const snap = buildLiveSpecialtySnapshot(c.snapshot, loaded.chart, new Date().toISOString());
    const a = answerSpecialtySnapshotQuestion(c.snapshot, c.question, snap as never);
    const evidenceIds = new Set<string>(((snap as { evidence?: { id: string }[] }).evidence ?? []).map((e) => e.id));
    return { text: renderResponseText(a), citations: a.citations, evidenceIds };
  }
  const a = await runClinicalSidebarChat({
    question: c.question,
    context: loaded.context,
    conflicts: [],
    forceDeterministic: true,
    env: {},
  });
  return { text: renderResponseText(a), citations: a.citations };
}

function pct(xs: number[], p: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i]!;
}
const r2 = (n: number) => Math.round(n * 100) / 100;
function stats(xs: number[]) {
  return { n: xs.length, p50: r2(pct(xs, 50)), p95: r2(pct(xs, 95)), max: r2(Math.max(...xs)), mean: r2(xs.reduce((a, b) => a + b, 0) / xs.length) };
}

async function main() {
  const repeatArg = process.argv.indexOf("--repeat");
  const repeat = repeatArg > 0 ? Number(process.argv[repeatArg + 1]) : 25;

  const probe = await loadHeavyChartFromPostgres(db);
  if (!probe) throw new Error(`${STRESS_MRN} not seeded. Run: npx tsx scripts/seed-heavy-chart.ts`);
  const itemIds = new Set(probe.context.items.map((i) => i.id));
  const itemById = new Map(probe.context.items.map((i) => [i.id, i]));

  // Correctness pass (warm chart)
  clearHeavyChartCache();
  const warm0 = await getIndexedChart(db, { revalidateMs: 60_000 });
  const results: {
    id: string; kind: Kind; question: string; correct: boolean; abstained: boolean; citations: number;
    citationsValid: boolean; needleCited: boolean | null; missingFacts: string[]; excerpt: string;
  }[] = [];
  for (const c of CASES) {
    const a = await answer(c, warm0!.loaded);
    const abstained = a.text.includes(NOT_DOCUMENTED);
    const missingFacts = c.facts.filter((alts) => !alts.some((re) => new RegExp(re, "i").test(a.text)));
    let citationsValid: boolean;
    if (a.evidenceIds) citationsValid = a.citations.length > 0 && a.citations.every((x) => a.evidenceIds!.has(x.itemId));
    else citationsValid = a.citations.every((x) => itemIds.has(x.itemId));
    let needleCited: boolean | null = null;
    if (c.citedMustContain) {
      needleCited = a.citations.some((x) => {
        const it = itemById.get(x.itemId);
        return it ? new RegExp(c.citedMustContain!, "i").test(`${it.title} ${it.valueText ?? ""}`) : false;
      });
    }
    const fabricated = c.kind === "abstention" && a.citations.length > 0;
    const correct =
      c.kind === "abstention"
        ? abstained && !fabricated
        : !abstained && missingFacts.length === 0 && citationsValid && needleCited !== false;
    results.push({
      id: c.id,
      kind: c.kind,
      question: c.question,
      correct,
      abstained,
      citations: a.citations.length,
      citationsValid,
      needleCited,
      missingFacts: missingFacts.map((f) => f.join(" | ")),
      excerpt: a.text.split("\n").slice(0, 3).join(" | ").slice(0, 260),
    });
  }

  // Latency: cold = fresh Postgres load of the full chart (+ snapshot assembly for snapshot cases) + answer.
  const cold: number[] = [];
  const coldLoad: number[] = [];
  const warm: number[] = [];
  for (let i = 0; i < repeat; i++) {
    for (const c of CASES) {
      const t0 = performance.now();
      const loaded = (await loadHeavyChartFromPostgres(db))!;
      const t1 = performance.now();
      await answer(c, loaded);
      const t2 = performance.now();
      coldLoad.push(t1 - t0);
      cold.push(t2 - t0);
    }
  }
  clearHeavyChartCache();
  await getIndexedChart(db, { revalidateMs: 3_600_000 }); // prime cache
  for (let i = 0; i < repeat; i++) {
    for (const c of CASES) {
      const t0 = performance.now();
      const w = (await getIndexedChart(db, { revalidateMs: 3_600_000 }))!;
      await answer(c, w.loaded);
      warm.push(performance.now() - t0);

    }
  }

  // Retrieval micro-benchmark: full scan vs inverted-index candidates (and result equality).
  const index = buildChartIndex(probe.context.items);
  const retrievalQs = CASES.filter((c) => !c.snapshot).map((c) => c.question);
  const fullScan: number[] = [];
  const indexed: number[] = [];
  let identical = 0;
  for (let i = 0; i < repeat * 4; i++) {
    for (const q of retrievalQs) {
      const t0 = performance.now();
      const a = relevantItems(q, probe.context.items);
      const t1 = performance.now();
      const b = indexedRelevantItems(index, q);
      const t2 = performance.now();
      fullScan.push(t1 - t0);
      indexed.push(t2 - t1);
      if (i === 0 && a.map((m) => m.item.id).join() === b.map((m) => m.item.id).join()) identical++;
    }
  }
  const candidateSizes = Object.fromEntries(
    retrievalQs.map((q) => [q, candidatePositions(index, q)?.size ?? probe.context.items.length]),
  );

  const byKind = (k: Kind) => results.filter((r) => r.kind === k);
  const summary = {
    generatedAt: new Date().toISOString(),
    patient: { mrn: STRESS_MRN, name: probe.context.displayName, sourceSystem: STRESS_SOURCE_SYSTEM, birthDate: probe.context.birthDate, patientId: probe.patientId },
    chart: {
      canonicalResources: Object.values(probe.resourceCounts).reduce((a, b) => a + b, 0),
      resourceCounts: probe.resourceCounts,
      chartItems: probe.context.items.length,
    },
    repeats: repeat,
    queries: CASES.length,
    accuracy: { correct: results.filter((r) => r.correct).length, total: results.length },
    abstention: { correct: byKind("abstention").filter((r) => r.correct).length, total: byKind("abstention").length },
    needles: { correct: byKind("needle").filter((r) => r.correct && r.needleCited).length, total: byKind("needle").length },
    citations: {
      validQueries: results.filter((r) => r.citationsValid).length,
      total: results.length,
      totalCitations: results.reduce((n, r) => n + r.citations, 0),
    },
    latencyMs: {
      coldDbLoadOnly: stats(coldLoad),
      coldDbLoadPlusAnswer: stats(cold),
      warmPreIndexedCache: stats(warm),
      indexBuild: r2(index.buildMs),
    },
    retrieval: {
      fullScan: stats(fullScan),
      invertedIndex: stats(indexed),
      identicalResults: `${identical}/${retrievalQs.length}`,
      candidateSizes,
    },
    cache: heavyChartCacheStats(),
    results,
  };

  const L = summary.latencyMs;
  const md = [
    "# Heavy-Chart Stress Test (synthetic)",
    "",
    `Generated: ${summary.generatedAt}  `,
    `Patient: **${summary.patient.name}** · MRN **${STRESS_MRN}** · source system \`${STRESS_SOURCE_SYSTEM}\` · DOB ${summary.patient.birthDate} (age 72). Synthetic data only; isolated from demo and default live-snapshot patient selection.`,
    "",
    "## Seeded chart",
    "",
    `- Canonical FHIR resources: **${summary.chart.canonicalResources}** (${Object.entries(probe.resourceCounts).map(([k, v]) => `${k} ${v}`).join(", ")})`,
    `- Cited chart items exposed to the sidebar engine: **${summary.chart.chartItems}** (uncapped loader; includes all ${probe.resourceCounts.DocumentReference ?? 0} DocumentReference notes)`,
    "- Planted needles: Holter 6.4 s sinus pause; 4 mm pulmonary nodule on CT chest; flecainide stopped for QT prolongation (outside fax); ground-level bathroom fall; zolpidem discontinued for nighttime confusion.",
    "- Deliberately absent: MRI brain, colonoscopy, hemoglobin A1c.",
    "",
    "## Results",
    "",
    "| Metric | Value |",
    "|---|---|",
    `| Accuracy | ${summary.accuracy.correct}/${summary.accuracy.total} |`,
    `| Needle-in-a-haystack (cited the planted note) | ${summary.needles.correct}/${summary.needles.total} |`,
    `| Missing-data abstention | ${summary.abstention.correct}/${summary.abstention.total} |`,
    `| Citation validity | ${summary.citations.validQueries}/${summary.citations.total} queries (${summary.citations.totalCitations} citations) |`,
    `| Cold: Postgres load only — p50 / p95 / max | ${L.coldDbLoadOnly.p50} / ${L.coldDbLoadOnly.p95} / ${L.coldDbLoadOnly.max} ms |`,
    `| Cold: Postgres load + answer — p50 / p95 / max | ${L.coldDbLoadPlusAnswer.p50} / ${L.coldDbLoadPlusAnswer.p95} / ${L.coldDbLoadPlusAnswer.max} ms |`,
    `| Warm: pre-indexed cache + answer — p50 / p95 / max | ${L.warmPreIndexedCache.p50} / ${L.warmPreIndexedCache.p95} / ${L.warmPreIndexedCache.max} ms |`,
    `| Retrieval full scan — p50 / p95 | ${summary.retrieval.fullScan.p50} / ${summary.retrieval.fullScan.p95} ms |`,
    `| Retrieval inverted index — p50 / p95 | ${summary.retrieval.invertedIndex.p50} / ${summary.retrieval.invertedIndex.p95} ms |`,
    `| Indexed retrieval identical to full scan | ${summary.retrieval.identicalResults} |`,
    `| Index build (one-time) / approx index size | ${L.indexBuild} ms / ${(summary.cache.indexBytes / 1024).toFixed(0)} KB |`,
    "",
    `Latency samples: ${repeat} repeats × ${CASES.length} queries per mode. Deterministic engine only (no LLM calls).`,
    "",
    "## Queries",
    "",
    "| ID | Kind | Question | Correct | Abstained | Citations | Citations valid | Answer excerpt |",
    "|---|---|---|---|---|---|---|---|",
    ...results.map((r) => `| ${r.id} | ${r.kind} | ${r.question} | ${r.correct ? "yes" : "NO"} | ${r.abstained ? "yes" : "no"} | ${r.citations} | ${r.citationsValid ? "yes" : "NO"} | ${r.excerpt.replace(/\|/g, "/")} |`),
    "",
  ].join("\n");

  const dir = resolve("docs/reports");
  await mkdir(dir, { recursive: true });
  await writeFile(resolve(dir, "heavy-chart-stress-test.json"), JSON.stringify(summary, null, 2) + "\n");
  await writeFile(resolve(dir, "heavy-chart-stress-test.md"), md);
  console.log(md);
  await db.$disconnect();
  if (summary.accuracy.correct !== summary.accuracy.total) process.exitCode = 2;
}

main().catch(async (e) => {
  console.error(e);
  await db.$disconnect();
  process.exit(1);
});
