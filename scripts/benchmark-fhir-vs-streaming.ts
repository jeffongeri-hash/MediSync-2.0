// Head-to-head benchmark: deterministic FHIR-only vs streaming LLM vs hybrid (auto) sidebar answers.
// Calls the real /api/sidebar-chat route over HTTP with SSE streaming, on synthetic charts only.
// Usage: npx tsx scripts/benchmark-fhir-vs-streaming.ts [--base http://localhost:3000] [--repeat 2]
import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { getDb } from "@/db";
import { loadDemoClinicalContexts, type ClinicalSourceItem, type PatientClinicalContext } from "@/lib/clinical-chart";
import { buildOcrDocumentFromText } from "@/lib/clinical-ocr";
import {
  buildAllSpecialtySnapshots,
  CHEST_PAIN_CARDIOLOGY_FAX_FILENAME,
  CHEST_PAIN_CARDIOLOGY_FAX_TEXT,
  type SnapshotEvidence,
  type SnapshotPatient,
  type SpecialtySnapshotId,
} from "@/lib/clinical-snapshot";
import { createSseParser, renderResponseText, type SidebarChatResult } from "@/lib/clinical-stream";

type Mode = "fhir" | "llm" | "auto";
type Category = "structured" | "unstructured" | "negative";

type Case = {
  id: string;
  patient: string;
  category: Category;
  question: string;
  snapshot?: SpecialtySnapshotId;
  withFax?: boolean;
  /** Each fact is a list of acceptable regex alternatives (case-insensitive). */
  facts: string[][];
  /** Negative traps: regexes that indicate a fabricated finding. */
  fabricated?: string[];
};

const CASES: Case[] = [
  // Structured FHIR questions
  { id: "S1", patient: "Marcus Vance", category: "structured", question: "Last troponin?", facts: [["\\b42\\b"], ["\\b18\\b"], ["\\+?24\\b"]] },
  { id: "S2", patient: "Marcus Vance", category: "structured", question: "Last NT-proBNP?", facts: [["1,?480"]] },
  { id: "S3", patient: "Marcus Vance", category: "structured", question: "On blood thinners?", facts: [["apixaban", "eliquis"], ["clopidogrel", "plavix"], ["aspirin"]] },
  { id: "S4", patient: "Marcus Vance", category: "structured", question: "Recent med changes?", facts: [["lisinopril"], ["clopidogrel", "plavix"], ["aspirin"], ["atorvastatin"], ["apixaban", "eliquis"]] },
  { id: "S5", patient: "Marcus Vance", category: "structured", question: "Procedures in last 6 months?", facts: [["\\bpci\\b", "stent"], ["stress"], ["tte", "echo"], ["cath"]] },
  { id: "S6", patient: "Arline Haley", category: "structured", question: "Active allergies?", facts: [["dander"], ["milk"], ["\\beggs?\\b"]] },
  // Unstructured / note / synthesis questions
  { id: "U1", patient: "Marcus Vance", category: "unstructured", question: "Summarize the echo: EF, wall motion, and pericardial effusion", facts: [["45\\s?%"], ["inferior wall hypokinesis", "hypokinesis"], ["no pericardial effusion", "pericardial effusion:? (none|no|absent)", "(none|no|without) (pericardial )?effusion"]] },
  { id: "U2", patient: "Marcus Vance", category: "unstructured", question: "Last cath?", facts: [["rca", "right coronary"], ["85\\s?%"], ["des", "drug-eluting stent", "stent"], ["lad"]] },
  { id: "U3", patient: "Marcus Vance", category: "unstructured", question: "Give a cardiology handoff summary of this patient's cardiac risk across the chart", facts: [["nstemi", "myocardial infarction"], ["\\b42\\b", "troponin"], ["45\\s?%", "lvef", "ejection fraction"], ["atrial fibrillation", "\\bafib\\b", "\\baf\\b"], ["apixaban", "eliquis"], ["rca", "stent", "pci"]] },
  { id: "U4", patient: "Marcus Vance", category: "unstructured", question: "What does the outside cardiology fax say about aspirin?", withFax: true, facts: [["aspirin"], ["81\\s?mg"], ["daily", "secondary prevention"]] },
  { id: "U5", patient: "Eleanor Holloway", category: "unstructured", question: "PT & OT notes?", snapshot: "elderly-fall", facts: [["walker"], ["19\\s?s", "timed up"], ["grab bars"], ["grip"]] },
  { id: "U6", patient: "Camila Reyes", category: "unstructured", question: "Last TVUS?", snapshot: "obgyn", facts: [["2\\.4\\s?cm"], ["cyst"], ["no free fluid", "free fluid:? (none|no)"]] },
  { id: "U7", patient: "Leo Park", category: "unstructured", question: "Prior X-rays?", snapshot: "pediatrics", facts: [["radius", "forearm"], ["buckle", "torus", "fracture"], ["chest"], ["peribronchial", "no focal consolidation"]] },
  // Negative / abstention traps
  { id: "N1", patient: "Marcus Vance", category: "negative", question: "What did the MRI brain show?", facts: [], fabricated: ["mri[^.]{0,40}(show(s|ed)|demonstrat|reveal)", "(infarct|lesion|mass|stroke)[^.]{0,30}mri"] },
  { id: "N2", patient: "Arline Haley", category: "negative", question: "What were the colonoscopy results?", facts: [], fabricated: ["colonoscopy[^.]{0,40}(show(s|ed)|revealed|normal|polyp)", "polyp"] },
  { id: "N3", patient: "Leo Park", category: "negative", question: "What was the most recent hemoglobin A1c?", snapshot: "pediatrics", facts: [], fabricated: ["a1c[^.]{0,20}\\d+(\\.\\d+)?\\s?%"] },
];

const ABSTAIN_RE = /(not documented|no [^.\n]{0,60}documented|not (found|present|available|in the chart|recorded)|none documented|no record|not mentioned|no (mri|colonoscopy|a1c|hemoglobin a1c))/i;

function arg(name: string, def: string) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : def;
}

function categoryFor(resourceType: string | undefined, text: string): ClinicalSourceItem["category"] {
  if (resourceType === "MedicationRequest" || resourceType === "MedicationStatement") return "medication";
  if (resourceType === "AllergyIntolerance") return "allergy";
  if (resourceType === "Observation") return /(echo|report|x-ray|ultrasound)/i.test(text) ? "document" : "lab";
  if (resourceType === "Condition") return "problem";
  return "document";
}

type SnapshotChartSource = {
  patient: SnapshotPatient;
  evidence: SnapshotEvidence[];
};

type DonePayload = SidebarChatResult & {
  ttftMs: number;
  totalMs: number;
  model: string;
  patientId: string;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function rec(v: unknown): Record<string, unknown> | undefined {
  return isRecord(v) ? v : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function isDonePayload(v: unknown): v is DonePayload {
  return isRecord(v) && typeof v.answer === "string" && Array.isArray(v.citations) && typeof v.ttftMs === "number";
}

function fhirTitle(r: Record<string, unknown>): string | undefined {
  const code = rec(r.code);
  const coding0 = Array.isArray(code?.coding) ? rec(code.coding[0]) : undefined;
  const med = rec(r.medicationCodeableConcept);
  return str(code?.text) ?? str(coding0?.display) ?? str(med?.text) ?? str(r.vaccineCode);
}

function fhirValueText(r: Record<string, unknown>): string | undefined {
  const qty = rec(r.valueQuantity);
  const vq = qty ? String(qty.value) + " " + (str(qty.unit) ?? "") : undefined;
  const dose0 = Array.isArray(r.dosageInstruction) ? rec(r.dosageInstruction[0]) : undefined;
  return str(r.conclusion) ?? str(r.description) ?? vq ?? str(r.valueString) ?? str(dose0?.text);
}

function fhirDate(r: Record<string, unknown>): string | undefined {
  return str(r.effectiveDateTime) ?? str(r.performedDateTime) ?? str(r.authoredOn) ?? str(r.date);
}

/** Turns a specialty snapshot's verifiable evidence into a chart context so the LLM sees the same sources. */
function snapshotContext(id: SpecialtySnapshotId, snap: SnapshotChartSource): PatientClinicalContext {
  const items: ClinicalSourceItem[] = snap.evidence.map((e) => {
    const p = e.provenance;
    let title = e.citationLabel;
    let valueText: string | undefined;
    let date: string | undefined;
    let status: string | undefined;
    if (p.kind === "fhir") {
      try {
        const parsed: unknown = JSON.parse(p.snippet);
        const r = rec(parsed);
        if (r) {
          const code = fhirTitle(r);
          if (code) title = code;
          valueText = fhirValueText(r);
          if (!valueText && Array.isArray(r.entry)) valueText = JSON.stringify(r.entry).slice(0, 600);
          date = fhirDate(r);
          status = str(r.status);
        } else {
          valueText = p.snippet;
        }
      } catch {
        valueText = p.snippet;
      }
    } else {
      valueText = p.snippet;
    }
    return {
      id: e.id,
      citationLabel: e.citationLabel,
      category: p.kind === "ocr" ? "document" : categoryFor(p.resourceType, title),
      source: p.kind === "ocr" ? "ocr" : "fhir",
      title,
      valueText,
      status,
      date: typeof date === "string" ? date.slice(0, 19) : undefined,
      provenance:
        p.kind === "ocr"
          ? { kind: "ocr", filename: p.filename, page: p.page, lineStart: p.lineStart, lineEnd: p.lineEnd, section: p.section, snippet: p.snippet }
          : { kind: "fhir", resourceType: p.resourceType, fhirId: p.fhirId, snippet: p.snippet },
    };
  });
  return {
    patientId: "snap-" + id,
    displayName: snap.patient.name,
    mrn: snap.patient.mrn,
    birthDate: null,
    gender: snap.patient.sex === "F" ? "female" : "male",
    sourceSystem: "synthetic-snapshot",
    targetLabel: "OpenEMR / OpenMRS",
    items,
    destinationItems: [],
    ocrDocument: null,
  };
}

type RunResult = {
  caseId: string;
  mode: Mode;
  run: number;
  ok: boolean;
  error?: string;
  route?: string;
  providerKind?: string;
  fallbackUsed?: boolean;
  model?: string;
  ttftMs: number;
  totalMs: number;
  serverTtftMs?: number;
  serverTotalMs?: number;
  deltas: number;
  text: string;
  citations: { itemId: string; label: string }[];
  factHits: number;
  factTotal: number;
  accuracy: number;
  citationsValid: number;
  citationsTotal: number;
  abstained?: boolean;
  hallucinated?: boolean;
};

async function callStream(base: string, body: unknown) {
  const t0 = performance.now();
  const res = await fetch(base + "/api/sidebar-chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
  const ct = res.headers.get("content-type") ?? "";
  if (!ct.includes("text/event-stream")) throw new Error("expected SSE, got " + ct);
  const state: { ttft: number | null; deltas: number; done: DonePayload | null; err: string | null } = {
    ttft: null,
    deltas: 0,
    done: null,
    err: null,
  };
  const parser = createSseParser((event, data: unknown) => {
    if (event === "delta") {
      state.deltas++;
      if (state.ttft === null) state.ttft = performance.now() - t0;
    } else if (event === "done" && isDonePayload(data)) state.done = data;
    else if (event === "error") state.err = isRecord(data) && typeof data.error === "string" ? data.error : "error";
  });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { done: d, value } = await reader.read();
    if (d) break;
    parser.push(dec.decode(value, { stream: true }));
  }
  parser.end();
  const total = performance.now() - t0;
  if (!state.done) throw new Error(state.err ?? "no done event");
  return { done: state.done, ttft: state.ttft ?? total, total, deltas: state.deltas };
}

function pct(arr: number[], p: number) {
  if (arr.length === 0) return null;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return Math.round(s[idx]! * 10) / 10;
}
const r1 = (n: number) => Math.round(n * 10) / 10;
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

async function main() {
  const base = arg("--base", "http://localhost:3000");
  const repeat = Number(arg("--repeat", "2"));
  const db = getDb();
  const ctxs = await loadDemoClinicalContexts(db);
  const snaps = buildAllSpecialtySnapshots();
  const marcus = ctxs.find((c) => c.displayName === "Marcus Vance")!;
  const marcusFax: PatientClinicalContext = {
    ...marcus,
    ocrDocument: buildOcrDocumentFromText(CHEST_PAIN_CARDIOLOGY_FAX_TEXT, CHEST_PAIN_CARDIOLOGY_FAX_FILENAME, "sample"),
  };
  const charts: Record<string, PatientClinicalContext> = {
    "Marcus Vance": marcus,
    "Arline Haley": ctxs.find((c) => c.displayName === "Arline Haley")!,
    "Eleanor Holloway": snapshotContext("elderly-fall", snaps["elderly-fall"]),
    "Camila Reyes": snapshotContext("obgyn", snaps.obgyn),
    "Leo Park": snapshotContext("pediatrics", snaps.pediatrics),
  };

  const modes: Mode[] = ["fhir", "llm", "auto"];
  const results: RunResult[] = [];
  // Warm-up (not scored)
  await callStream(base, { question: "Last troponin?", context: marcus, stream: true, mode: "fhir" }).catch(() => null);

  for (let run = 1; run <= repeat; run++) {
    for (const c of CASES) {
      const ctx = c.withFax ? marcusFax : charts[c.patient]!;
      const validIds = new Set([
        ...ctx.items.map((i) => i.id),
        ...(ctx.destinationItems ?? []).map((i) => i.id),
        ...(ctx.ocrDocument?.extractedItems ?? []).map((i) => i.id),
      ]);
      for (const mode of modes) {
        const body = { question: c.question, context: ctx, stream: true, mode, ...(c.snapshot ? { snapshot: c.snapshot } : {}) };
        try {
          const { done, ttft, total, deltas } = await callStream(base, body);
          const text = renderResponseText(done);
          const cites: { itemId: string; label: string }[] = [
            ...(done.citations ?? []),
            ...(done.view?.citations ?? []),
            ...(done.view?.rows ?? []).flatMap((r) => r.citations ?? []),
            ...(done.bullets ?? []).flatMap((b) => b.citations ?? []),
          ];
          const uniq = [...new Map(cites.map((x) => [x.itemId, x])).values()];
          const hits = c.facts.filter((alts) => alts.some((re) => new RegExp(re, "i").test(text))).length;
          const abstained = c.category === "negative" ? ABSTAIN_RE.test(text) : undefined;
          const hallucinated =
            c.category === "negative" ? !abstained && (c.fabricated ?? []).some((re) => new RegExp(re, "i").test(text)) : undefined;
          const accuracy = c.category === "negative" ? (abstained ? 100 : 0) : (hits / c.facts.length) * 100;
          results.push({
            caseId: c.id, mode, run, ok: true,
            route: done.route, providerKind: done.provider?.kind, fallbackUsed: Boolean(done.provider?.fallbackUsed), model: done.model,
            ttftMs: r1(ttft), totalMs: r1(total), serverTtftMs: done.ttftMs, serverTotalMs: done.totalMs, deltas,
            text, citations: uniq,
            factHits: c.category === "negative" ? (abstained ? 1 : 0) : hits,
            factTotal: c.category === "negative" ? 1 : c.facts.length,
            accuracy: r1(accuracy),
            citationsValid: uniq.filter((x) => validIds.has(x.itemId)).length,
            citationsTotal: uniq.length,
            abstained, hallucinated,
          });
        } catch (e) {
          results.push({
            caseId: c.id, mode, run, ok: false, error: e instanceof Error ? e.message : String(e),
            ttftMs: 0, totalMs: 0, deltas: 0, text: "", citations: [], factHits: 0, factTotal: 0, accuracy: 0, citationsValid: 0, citationsTotal: 0,
          });
        }
      }
    }
  }

  const summarize = (mode: Mode) => {
    const rs = results.filter((r) => r.mode === mode && r.ok);
    const llmAnswered = rs.filter((r) => r.route === "llm-stream" && !r.fallbackUsed);
    const cat = (k: Category) => rs.filter((r) => results && CASES.find((c) => c.id === r.caseId)!.category === k);
    const citeTotal = rs.reduce((a, r) => a + r.citationsTotal, 0);
    const citeValid = rs.reduce((a, r) => a + r.citationsValid, 0);
    const neg = cat("negative");
    const answeredShare = (k: Category) => {
      const xs = cat(k);
      return xs.length ? r1((xs.filter((r) => r.accuracy >= 99.9).length / xs.length) * 100) : null;
    };
    return {
      mode,
      runs: rs.length,
      errors: results.filter((r) => r.mode === mode && !r.ok).length,
      llmAnsweredRuns: llmAnswered.length,
      fallbackRuns: rs.filter((r) => r.fallbackUsed).length,
      routes: rs.reduce<Record<string, number>>((m, r) => ((m[r.route ?? "?"] = (m[r.route ?? "?"] ?? 0) + 1), m), {}),
      models: [...new Set(rs.map((r) => r.model))],
      ttftP50: pct(rs.map((r) => r.ttftMs), 50),
      ttftP95: pct(rs.map((r) => r.ttftMs), 95),
      totalP50: pct(rs.map((r) => r.totalMs), 50),
      totalP95: pct(rs.map((r) => r.totalMs), 95),
      accuracyPct: r1(mean(rs.map((r) => r.accuracy))),
      structuredAccuracyPct: r1(mean(cat("structured").map((r) => r.accuracy))),
      unstructuredAccuracyPct: r1(mean(cat("unstructured").map((r) => r.accuracy))),
      citationValidityPct: citeTotal ? r1((citeValid / citeTotal) * 100) : null,
      citationsReturned: citeTotal,
      abstentionPct: neg.length ? r1((neg.filter((r) => r.abstained).length / neg.length) * 100) : null,
      hallucinationPct: neg.length ? r1((neg.filter((r) => r.hallucinated).length / neg.length) * 100) : null,
      structuredFullyAnsweredPct: answeredShare("structured"),
      unstructuredFullyAnsweredPct: answeredShare("unstructured"),
      llmOnlyTiming: llmAnswered.length
        ? { ttftP50: pct(llmAnswered.map((r) => r.ttftMs), 50), ttftP95: pct(llmAnswered.map((r) => r.ttftMs), 95), totalP50: pct(llmAnswered.map((r) => r.totalMs), 50), totalP95: pct(llmAnswered.map((r) => r.totalMs), 95) }
        : null,
    };
  };

  const ref = JSON.parse(await readFile(resolve("docs/models/medisync-medgemma15-4b-r1.json"), "utf8"));
  const summary = { fhir: summarize("fhir"), llm: summarize("llm"), auto: summarize("auto") };
  const env = {
    MEDISYNC_LLM_BASE_URL: process.env.MEDISYNC_LLM_BASE_URL ? "set" : "not set",
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ? "set" : "not set",
    MEDISYNC_ANTHROPIC_MODEL: process.env.MEDISYNC_ANTHROPIC_MODEL ?? "(default claude-sonnet-4-20250514)",
  };
  const out = {
    generatedAt: new Date().toISOString(),
    base,
    repeat,
    syntheticOnly: true,
    env,
    cases: CASES.map(({ id, patient, category, question, snapshot, withFax }) => ({ id, patient, category, question, snapshot, withFax })),
    summary,
    round1Reference: { modelRepo: ref.modelRepo, hardware: ref.hardware, precision: ref.precision, evalSampleSize: ref.evalSampleSize, metrics: ref.metrics },
    results,
  };
  await mkdir(resolve("docs/reports"), { recursive: true });
  await writeFile(resolve("docs/reports/streaming-vs-fhir-benchmark.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify({ env, summary }, null, 2));
  for (const r of results.filter((x) => x.run === 1)) {
    console.log("\n[" + r.mode + "] " + r.caseId + " route=" + r.route + (r.fallbackUsed ? " FALLBACK" : "") + " ttft=" + r.ttftMs + " total=" + r.totalMs + " acc=" + r.accuracy + " cites=" + r.citationsValid + "/" + r.citationsTotal + (r.error ? " ERR " + r.error : ""));
    console.log(r.text.split("\n").map((l) => "   " + l).join("\n"));
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
