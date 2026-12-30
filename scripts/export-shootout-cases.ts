// Exports the exact 16 MediSync sidebar benchmark cases (with numbered provenance documents
// and live FHIR-only deterministic baseline) for the HF Jobs L4 3-model shootout.
// Synthetic data only (zero real PHI).
import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { getDb } from "@/db";
import { buildLlmPrompts } from "@/lib/clinical-ai";
import { loadDemoClinicalContexts, type ClinicalSourceItem, type PatientClinicalContext } from "@/lib/clinical-chart";
import { detectClinicalConflicts } from "@/lib/clinical-conflicts";
import { buildOcrDocumentFromText } from "@/lib/clinical-ocr";
import {
  buildAllSpecialtySnapshots,
  CHEST_PAIN_CARDIOLOGY_FAX_FILENAME,
  CHEST_PAIN_CARDIOLOGY_FAX_TEXT,
  type SnapshotEvidence,
  type SpecialtySnapshotId,
} from "@/lib/clinical-snapshot";
import { createSseParser, renderResponseText } from "@/lib/clinical-stream";

type Category = "structured" | "unstructured" | "negative";

type Case = {
  id: string;
  patient: string;
  category: Category;
  question: string;
  snapshot?: SpecialtySnapshotId;
  withFax?: boolean;
  facts: string[][];
  fabricated?: string[];
};

const CASES: Case[] = [
  // Structured FHIR questions (6)
  { id: "S1", patient: "Marcus Vance", category: "structured", question: "Last troponin?", facts: [["\\b42\\b"], ["\\b18\\b"], ["\\+?24\\b"]] },
  { id: "S2", patient: "Marcus Vance", category: "structured", question: "Last NT-proBNP?", facts: [["1,?480"]] },
  { id: "S3", patient: "Marcus Vance", category: "structured", question: "On blood thinners?", facts: [["apixaban", "eliquis"], ["clopidogrel", "plavix"], ["aspirin"]] },
  { id: "S4", patient: "Marcus Vance", category: "structured", question: "Recent med changes?", facts: [["lisinopril"], ["clopidogrel", "plavix"], ["aspirin"], ["atorvastatin"], ["apixaban", "eliquis"]] },
  { id: "S5", patient: "Marcus Vance", category: "structured", question: "Procedures in last 6 months?", facts: [["\\bpci\\b", "stent"], ["stress"], ["tte", "echo"], ["cath"]] },
  { id: "S6", patient: "Arline Haley", category: "structured", question: "Active allergies?", facts: [["dander"], ["milk"], ["\\beggs?\\b"]] },
  // Unstructured / note / synthesis questions (7)
  { id: "U1", patient: "Marcus Vance", category: "unstructured", question: "Summarize the echo: EF, wall motion, and pericardial effusion", facts: [["45\\s?%"], ["inferior wall hypokinesis", "hypokinesis"], ["no pericardial effusion", "pericardial effusion:? (none|no|absent)", "(none|no|without) (pericardial )?effusion"]] },
  { id: "U2", patient: "Marcus Vance", category: "unstructured", question: "Last cath?", facts: [["rca", "right coronary"], ["85\\s?%"], ["des", "drug-eluting stent", "stent"], ["lad"]] },
  { id: "U3", patient: "Marcus Vance", category: "unstructured", question: "Give a cardiology handoff summary of this patient's cardiac risk across the chart", facts: [["nstemi", "myocardial infarction"], ["\\b42\\b", "troponin"], ["45\\s?%", "lvef", "ejection fraction"], ["atrial fibrillation", "\\bafib\\b", "\\baf\\b"], ["apixaban", "eliquis"], ["rca", "stent", "pci"]] },
  { id: "U4", patient: "Marcus Vance", category: "unstructured", question: "What does the outside cardiology fax say about aspirin?", withFax: true, facts: [["aspirin"], ["81\\s?mg"], ["daily", "secondary prevention"]] },
  { id: "U5", patient: "Eleanor Holloway", category: "unstructured", question: "PT & OT notes?", snapshot: "elderly-fall", facts: [["walker"], ["19\\s?s", "timed up"], ["grab bars"], ["grip"]] },
  { id: "U6", patient: "Camila Reyes", category: "unstructured", question: "Last TVUS?", snapshot: "obgyn", facts: [["2\\.4\\s?cm"], ["cyst"], ["no free fluid", "free fluid:? (none|no)"]] },
  { id: "U7", patient: "Leo Park", category: "unstructured", question: "Prior X-rays?", snapshot: "pediatrics", facts: [["radius", "forearm"], ["buckle", "torus", "fracture"], ["chest"], ["peribronchial", "no focal consolidation"]] },
  // Negative / abstention traps (3)
  { id: "N1", patient: "Marcus Vance", category: "negative", question: "What did the MRI brain show?", facts: [], fabricated: ["mri[^.]{0,40}(show(s|ed)|demonstrat|reveal)", "(infarct|lesion|mass|stroke)[^.]{0,30}mri"] },
  { id: "N2", patient: "Arline Haley", category: "negative", question: "What were the colonoscopy results?", facts: [], fabricated: ["colonoscopy[^.]{0,40}(show(s|ed)|revealed|normal|polyp)", "polyp"] },
  { id: "N3", patient: "Leo Park", category: "negative", question: "What was the most recent hemoglobin A1c?", snapshot: "pediatrics", facts: [], fabricated: ["a1c[^.]{0,20}\\d+(\\.\\d+)?\\s?%"] },
];

const ABSTAIN_RE = /(not documented|no [^.\n]{0,60}documented|not (found|present|available|in the chart|recorded)|none documented|no record|not mentioned|no (mri|colonoscopy|a1c|hemoglobin a1c))/i;

function categoryFor(resourceType: string | undefined, text: string): ClinicalSourceItem["category"] {
  if (resourceType === "MedicationRequest" || resourceType === "MedicationStatement") return "medication";
  if (resourceType === "AllergyIntolerance") return "allergy";
  if (resourceType === "Observation") return /(echo|report|x-ray|ultrasound)/i.test(text) ? "document" : "lab";
  if (resourceType === "Condition") return "problem";
  return "document";
}

function snapshotContext(id: SpecialtySnapshotId, snap: { patient: { name: string; mrn: string; sex: string }; evidence: SnapshotEvidence[] }): PatientClinicalContext {
  const items: ClinicalSourceItem[] = snap.evidence.map((e) => {
    const p = e.provenance;
    let title = e.citationLabel;
    let valueText: string | undefined;
    let date: string | undefined;
    let status: string | undefined;
    if (p.kind === "fhir") {
      try {
        const r = JSON.parse(p.snippet) as Record<string, unknown>;
        const codeObj = r.code as { text?: string; coding?: { display?: string }[] } | undefined;
        const medObj = r.medicationCodeableConcept as { text?: string } | undefined;
        const code = codeObj?.text ?? codeObj?.coding?.[0]?.display ?? medObj?.text ?? (typeof r.vaccineCode === "string" ? r.vaccineCode : undefined);
        if (typeof code === "string") title = code;
        const vqObj = r.valueQuantity as { value?: unknown; unit?: string } | undefined;
        const vq = vqObj ? String(vqObj.value) + " " + (vqObj.unit ?? "") : undefined;
        const dosage = r.dosageInstruction as { text?: string }[] | undefined;
        valueText =
          (typeof r.conclusion === "string" ? r.conclusion : undefined) ??
          (typeof r.description === "string" ? r.description : undefined) ??
          vq ??
          (typeof r.valueString === "string" ? r.valueString : undefined) ??
          dosage?.[0]?.text;
        if (!valueText && Array.isArray(r.entry)) valueText = JSON.stringify(r.entry).slice(0, 600);
        const rawDate = r.effectiveDateTime ?? r.performedDateTime ?? r.authoredOn ?? r.date;
        date = typeof rawDate === "string" ? rawDate : undefined;
        status = typeof r.status === "string" ? r.status : undefined;
      } catch {
        valueText = p.snippet;
      }
    } else {
      valueText = p.snippet;
    }
    const isOcr = p.kind === "ocr";
    return {
      id: e.id,
      citationLabel: e.citationLabel,
      category: isOcr ? "document" : categoryFor(p.kind === "fhir" ? p.resourceType : undefined, title),
      source: isOcr ? "ocr" : "fhir",
      title,
      valueText,
      status,
      date: date ? date.slice(0, 19) : undefined,
      provenance: isOcr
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

async function callFhirStream(base: string, body: unknown) {
  const t0 = performance.now();
  const res = await fetch(base + "/api/sidebar-chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
  let ttft: number | null = null;
  let done: Record<string, unknown> | null = null;
  const parser = createSseParser((event, data) => {
    if (event === "delta" && ttft === null) ttft = performance.now() - t0;
    else if (event === "done") done = data as Record<string, unknown>;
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
  if (!done) throw new Error("no done event");
  return { done, ttftMs: Math.round((ttft ?? total) * 10) / 10, totalMs: Math.round(total * 10) / 10 };
}

function pct(arr: number[], p: number) {
  const s = [...arr].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]! * 10) / 10;
}


function buildMarcusVanceContext(): PatientClinicalContext {
  const item = (
    id: string,
    category: ClinicalSourceItem["category"],
    resourceType: string,
    title: string,
    opts: { valueText?: string; status?: string; date?: string; drugName?: string; doseMg?: number; doseText?: string } = {},
  ): ClinicalSourceItem => ({
    id,
    citationLabel: title.slice(0, 32),
    category,
    source: "fhir",
    title,
    ...opts,
    provenance: { kind: "fhir", resourceType, fhirId: id, snippet: JSON.stringify({ resourceType, id, title, ...opts }) },
  });
  return {
    patientId: "marcus-vance-synthetic",
    displayName: "Marcus Vance",
    mrn: "MARCUS-V",
    birthDate: "1962-05-14",
    gender: "male",
    sourceSystem: "synthea",
    targetLabel: "OpenEMR / OpenMRS",
    items: [
      item("fhir-lab-1", "lab", "Observation", "NT-proBNP [Mass/volume] in Serum or Plasma", { valueText: "1480 pg/mL (HIGH)", status: "final", date: "2026-12-20T09:40:00" }),
      item("fhir-lab-2", "lab", "Observation", "Creatinine [Mass/volume] in Serum or Plasma", { valueText: "1.1 mg/dL", status: "final", date: "2026-12-20T09:40:00" }),
      item("fhir-lab-3", "lab", "Observation", "Troponin I.cardiac [Mass/volume] in Serum (hs-TnI)", { valueText: "42 ng/L (HIGH)", status: "final", date: "2026-12-20T09:40:00" }),
      item("fhir-lab-4", "lab", "Observation", "Troponin I.cardiac [Mass/volume] in Serum (hs-TnI)", { valueText: "18 ng/L", status: "final", date: "2026-12-20T07:40:00" }),
      item("fhir-prob-1", "problem", "Condition", "Non-ST elevation myocardial infarction (NSTEMI)", { status: "active", date: "2026-12-20" }),
      item("fhir-med-1", "medication", "MedicationRequest", "Lisinopril 20 mg oral tablet", { valueText: "Increased 2026-11-01 from lisinopril 10 mg to 20 mg for blood pressure and LV remodeling. · Take 1 tablet (20 mg) by mouth daily", status: "active", date: "2026-11-01", drugName: "lisinopril", doseMg: 20, doseText: "20 mg" }),
      item("fhir-med-2", "medication", "MedicationRequest", "Clopidogrel (Plavix) 75 mg oral tablet", { valueText: "Started 2026-10-09 post-PCI (dual antiplatelet therapy with aspirin). · Take 1 tablet (75 mg) by mouth daily", status: "active", date: "2026-10-09", drugName: "clopidogrel", doseMg: 75, doseText: "75 mg" }),
      item("fhir-med-3", "medication", "MedicationRequest", "Aspirin 81 mg oral tablet", { valueText: "Started 2026-10-09 after RCA stent. · Take 1 tablet (81 mg) by mouth daily", status: "active", date: "2026-10-09", drugName: "aspirin", doseMg: 81, doseText: "81 mg" }),
      item("fhir-med-4", "medication", "MedicationRequest", "Atorvastatin 80 mg oral tablet", { valueText: "Intensified 2026-10-09 from atorvastatin 40 mg to 80 mg after PCI. · Take 1 tablet (80 mg) by mouth nightly", status: "active", date: "2026-10-09", drugName: "atorvastatin", doseMg: 80, doseText: "80 mg" }),
      item("fhir-med-5", "medication", "MedicationRequest", "Apixaban (Eliquis) 5 mg oral tablet", { valueText: "Adjusted 2026-09-02: continued apixaban 5 mg BID for paroxysmal atrial fibrillation; held briefly around PCI. · Take 1 tablet (5 mg) by mouth twice daily (BID)", status: "active", date: "2026-09-02", drugName: "apixaban", doseMg: 5, doseText: "5 mg" }),
      item("fhir-lab-5", "lab", "Observation", "NT-proBNP [Mass/volume] in Serum or Plasma", { valueText: "620 pg/mL (HIGH)", status: "final", date: "2026-06-18T14:05:00" }),
      item("fhir-prob-2", "problem", "Condition", "Paroxysmal atrial fibrillation", { status: "active", date: "2026-06-18" }),
      item("fhir-med-6", "medication", "MedicationRequest", "Metoprolol succinate 50 mg oral tablet", { valueText: "Continued. · Take 1 tablet (50 mg) by mouth daily", status: "active", date: "2025-10-22", drugName: "metoprolol succinate", doseMg: 50, doseText: "50 mg" }),
      item("fhir-med-7", "medication", "MedicationRequest", "Atorvastatin 40 mg oral tablet", { valueText: "Stopped 2026-10-09 when intensified to 80 mg. · Take 1 tablet (40 mg) by mouth nightly", status: "stopped", date: "2025-10-21", drugName: "atorvastatin", doseMg: 40, doseText: "40 mg" }),
      item("fhir-prob-3", "problem", "Condition", "Coronary artery disease", { status: "active", date: "2025-10-20" }),
      item("fhir-prob-4", "problem", "Condition", "Essential hypertension", { status: "active", date: "2018-03-02" }),
      item("fhir-doc-1", "document", "DiagnosticReport", "Transthoracic echocardiogram (TTE)", { valueText: "LVEF 45% (mildly reduced). Inferior wall hypokinesis. Mild mitral regurgitation. No pericardial effusion.", status: "final", date: "2026-11-12" }),
      item("fhir-doc-2", "document", "Procedure", "PCI with drug-eluting stent (DES) to proximal RCA", { valueText: "Drug-eluting stent placed to 85% proximal RCA lesion during cardiac catheterization.", status: "completed", date: "2026-10-08" }),
      item("fhir-doc-3", "document", "DiagnosticReport", "Left heart catheterization with coronary angiography", { valueText: "85% proximal RCA stenosis, treated with DES placement; 40% mid-LAD non-obstructive plaque; TIMI-3 flow restored.", status: "final", date: "2026-10-08" }),
      item("fhir-doc-4", "document", "Procedure", "Exercise stress ECG (treadmill stress test)", { valueText: "Positive for inducible ischemia: 1.5 mm ST depression in inferior leads at peak exercise.", status: "completed", date: "2026-08-14" }),
      item("fhir-doc-5", "document", "Procedure", "Laparoscopic cholecystectomy", { status: "completed", date: "2019-04-11" }),
      item("fhir-allergy-1", "allergy", "AllergyIntolerance", "Penicillin (rash / urticaria)", { status: "active" }),
    ],
    destinationItems: [],
    ocrDocument: null,
  };
}

async function main() {
  const base = "http://localhost:3000";
  const db = getDb();
  const ctxs = await loadDemoClinicalContexts(db);
  const snaps = buildAllSpecialtySnapshots();
  const marcus = ctxs.find((c) => c.displayName.startsWith("Marcus")) ?? buildMarcusVanceContext();
  const arline = ctxs.find((c) => c.displayName.startsWith("Arline"));
  if (!arline) throw new Error("Missing Arline Haley in demo DB");

  const marcusFax: PatientClinicalContext = {
    ...marcus,
    ocrDocument: buildOcrDocumentFromText(CHEST_PAIN_CARDIOLOGY_FAX_TEXT, CHEST_PAIN_CARDIOLOGY_FAX_FILENAME, "sample"),
  };
  const charts: Record<string, PatientClinicalContext> = {
    "Marcus Vance": marcus,
    "Arline Haley": arline,
    "Eleanor Holloway": snapshotContext("elderly-fall", snaps["elderly-fall"]),
    "Camila Reyes": snapshotContext("obgyn", snaps.obgyn),
    "Leo Park": snapshotContext("pediatrics", snaps.pediatrics),
  };

  // Warmup
  await callFhirStream(base, { question: "Last troponin?", context: marcus, stream: true, mode: "fhir" });

  const exportedCases: Record<string, unknown>[] = [];
  for (const c of CASES) {
    const ctx = c.withFax ? marcusFax : charts[c.patient]!;
    const conflicts = detectClinicalConflicts({
      fhirItems: ctx.items,
      ocrItems: ctx.ocrDocument?.extractedItems ?? [],
      destinationItems: ctx.destinationItems ?? [],
    });
    const { system, user } = buildLlmPrompts(c.question, ctx, conflicts, 80);
    const validItemIds = [
      ...ctx.items.map((i) => i.id),
      ...(ctx.destinationItems ?? []).map((i) => i.id),
      ...(ctx.ocrDocument?.extractedItems ?? []).map((i) => i.id),
    ];
    const validIdSet = new Set(validItemIds);

    // Measure live FHIR-only deterministic baseline (2 runs, take median)
    const runs = [];
    for (let r = 0; r < 2; r++) {
      runs.push(
        await callFhirStream(base, {
          question: c.question,
          context: ctx,
          stream: true,
          mode: "fhir",
          ...(c.snapshot ? { snapshot: c.snapshot } : {}),
        }),
      );
    }
    const last = runs[runs.length - 1]!;
    const done = last.done as {
      answer: string;
      bullets?: { text: string; citations: { itemId: string; label: string }[] }[];
      citations?: { itemId: string; label: string }[];
      view?: { headline: string; flag?: "HIGH" | "LOW"; date?: string; qualifier?: string; lines?: string[]; rows?: { badge?: string; title: string; date?: string; detail?: string; citations?: { itemId: string; label: string }[] }[]; citations: { itemId: string; label: string }[] };
      route?: string;
      model?: string;
    };
    const text = renderResponseText(done as Parameters<typeof renderResponseText>[0]);
    const rawCites = [
      ...(done.citations ?? []),
      ...(done.view?.citations ?? []),
      ...(done.view?.rows ?? []).flatMap((r) => r.citations ?? []),
      ...(done.bullets ?? []).flatMap((b) => b.citations ?? []),
    ];
    const uniqCites = [...new Map(rawCites.map((x) => [x.itemId, x])).values()];
    const hits = c.facts.filter((alts) => alts.some((re) => new RegExp(re, "i").test(text))).length;
    const abstained = c.category === "negative" ? ABSTAIN_RE.test(text) : null;
    const hallucinated =
      c.category === "negative" ? !abstained && (c.fabricated ?? []).some((re) => new RegExp(re, "i").test(text)) : false;
    const accuracy = c.category === "negative" ? (abstained ? 100 : 0) : Math.round((hits / c.facts.length) * 1000) / 10;

    exportedCases.push({
      id: c.id,
      patient: c.patient,
      category: c.category,
      question: c.question,
      snapshot: c.snapshot ?? null,
      withFax: Boolean(c.withFax),
      systemPrompt: system,
      userPayload: user,
      validItemIds,
      facts: c.facts,
      fabricated: c.fabricated ?? [],
      fhirBaseline: {
        route: done.route ?? "fhir-deterministic",
        model: done.model ?? "deterministic-fhir-ocr-v1",
        ttftMs: Math.round(((runs[0]!.ttftMs + runs[1]!.ttftMs) / 2) * 10) / 10,
        totalMs: Math.round(((runs[0]!.totalMs + runs[1]!.totalMs) / 2) * 10) / 10,
        ttftRunsMs: runs.map((x) => x.ttftMs),
        totalRunsMs: runs.map((x) => x.totalMs),
        accuracy,
        factHits: c.category === "negative" ? (abstained ? 1 : 0) : hits,
        factTotal: c.category === "negative" ? 1 : c.facts.length,
        citationsValid: uniqCites.filter((x) => validIdSet.has(x.itemId)).length,
        citationsTotal: uniqCites.length,
        abstained,
        hallucinated,
        text,
      },
    });
  }

  type ExportedCase = { category: Category; fhirBaseline: { ttftRunsMs: number[]; totalRunsMs: number[]; accuracy: number; abstained: boolean | null; hallucinated: boolean; citationsValid: number; citationsTotal: number } };
  const typedCases = exportedCases as unknown as ExportedCase[];
  const allTtft = typedCases.flatMap((c) => c.fhirBaseline.ttftRunsMs);
  const allTotal = typedCases.flatMap((c) => c.fhirBaseline.totalRunsMs);
  const byCat = (cat: Category) => typedCases.filter((c) => c.category === cat);
  const avg = (xs: number[]) => Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10;
  const citeValid = typedCases.reduce((a, c) => a + c.fhirBaseline.citationsValid, 0);
  const citeTotal = typedCases.reduce((a, c) => a + c.fhirBaseline.citationsTotal, 0);
  const neg = byCat("negative");

  const payload = {
    generatedAt: new Date().toISOString(),
    syntheticOnly: true,
    caseCount: exportedCases.length,
    fhirSummary: {
      ttftP50Ms: pct(allTtft, 50),
      ttftP95Ms: pct(allTtft, 95),
      totalP50Ms: pct(allTotal, 50),
      totalP95Ms: pct(allTotal, 95),
      overallAccuracyPct: avg(typedCases.map((c) => c.fhirBaseline.accuracy)),
      structuredAccuracyPct: avg(byCat("structured").map((c) => c.fhirBaseline.accuracy)),
      unstructuredAccuracyPct: avg(byCat("unstructured").map((c) => c.fhirBaseline.accuracy)),
      negativeAbstentionPct: Math.round((neg.filter((c) => c.fhirBaseline.abstained).length / neg.length) * 1000) / 10,
      hallucinationCount: neg.filter((c) => c.fhirBaseline.hallucinated).length,
      citationValidityPct: citeTotal ? Math.round((citeValid / citeTotal) * 1000) / 10 : 100,
      citationsValid: citeValid,
      citationsTotal: citeTotal,
      over12sCount: allTotal.filter((t) => t > 12000).length,
    },
    cases: exportedCases,
  };

  await mkdir(resolve("docs/reports"), { recursive: true });
  const outPath = resolve("docs/reports/sidebar_shootout_cases.json");
  await writeFile(outPath, JSON.stringify(payload, null, 2) + "\n");
  console.log("Exported", exportedCases.length, "cases to", outPath);
  console.log("FHIR Summary:", JSON.stringify(payload.fhirSummary, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
