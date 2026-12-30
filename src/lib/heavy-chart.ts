// Heavy-chart stress-test support: deterministic synthetic generator for ONE isolated stress patient
// (SYN-STRESS-1000), an uncapped Postgres chart loader, and a lightweight per-patient pre-indexed cache
// (inverted token index) for repeated sidebar queries. Synthetic data only — zero real PHI.
import { createHash } from "node:crypto";
import type { Db } from "@/db";
import type { ClinicalSourceItem, PatientClinicalContext } from "./clinical-chart";
import { SYNONYMS, conceptTerms, itemText, relevantItems, type RelevanceMatch } from "./clinical-abstention";
import type { FhirJson, LivePatientChart, LiveResource } from "./clinical-snapshot-live";

export const STRESS_SOURCE_SYSTEM = "stress-test";
export const STRESS_MRN = "SYN-STRESS-1000";
export const STRESS_PATIENT_NAME = "Margaret900 StressTest";
export const STRESS_BIRTH_DATE = "1954-06-15"; // age 72 as of 2026-12-24

export function isStressTestSource(sourceSystem: string | null | undefined): boolean {
  return sourceSystem === STRESS_SOURCE_SYSTEM;
}

// ---------------------------------------------------------------------------
// Deterministic generator
// ---------------------------------------------------------------------------

export type SeedResource = { resourceType: string; fhirId: string; resource: FhirJson; sourceDate: string | null; sourcePath: string };

export type HeavyChartFixture = {
  resources: SeedResource[];
  breakdown: Record<string, number>;
  needles: Record<string, string>;
};

/** Small deterministic PRNG (mulberry32). */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 86_400_000;
const END = Date.UTC(2026, 11, 20, 14, 0, 0);
function isoAt(daysAgo: number, minuteOffset = 0): string {
  return new Date(END - daysAgo * DAY + minuteOffset * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

const LOINC = "http://loinc.org";

export function generateHeavyChart(opts: { notes?: number; labs?: number; meds?: number; seed?: number } = {}): HeavyChartFixture {
  const noteCount = opts.notes ?? 640;
  const labCount = opts.labs ?? 330;
  const medCount = opts.meds ?? 60;
  const rnd = prng(opts.seed ?? 1000);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const resources: SeedResource[] = [];
  const subj = { reference: `Patient/${STRESS_MRN}` };
  const add = (resourceType: string, fhirId: string, resource: FhirJson, sourceDate: string | null) =>
    resources.push({ resourceType, fhirId, resource: { resourceType, id: fhirId, ...resource }, sourceDate, sourcePath: `Bundle.entry[${resources.length}]` });

  add("Patient", STRESS_MRN, {
    identifier: [{ system: "urn:medisync:stress-test", value: STRESS_MRN }],
    name: [{ family: "StressTest", given: ["Margaret900"], text: STRESS_PATIENT_NAME }],
    gender: "female",
    birthDate: STRESS_BIRTH_DATE,
  }, null);

  // ---- Notes / documents (DocumentReference with base64 text) ----
  const kinds = [
    { kind: "Cardiology progress note", n: 120, author: "Dr. Lena Ortiz, MD (Cardiology)" },
    { kind: "Emergency department note", n: 100, author: "Dr. Sam Whitfield, MD (Emergency Medicine)" },
    { kind: "Primary care office visit", n: 140, author: "Dr. Priya Natarajan, MD (Family Medicine)" },
    { kind: "Imaging report", n: 80, author: "Dr. Owen Blake, MD (Radiology)" },
    { kind: "Discharge summary", n: 60, author: "Dr. Hannah Cole, MD (Hospital Medicine)" },
    { kind: "Consult note", n: 70, author: "Dr. Marcus Lee, MD (Pulmonology)" },
    { kind: "Outside records fax", n: 70, author: "Lakeside Community Clinic (outside fax)" },
  ];
  const complaints = ["exertional dyspnea", "palpitations", "fatigue", "ankle swelling", "stable angina", "dizziness", "knee pain", "cough", "poor sleep", "blood pressure follow-up"];
  const plans = ["continue current regimen", "repeat labs in 3 months", "encourage daily walking", "low-sodium diet reinforced", "follow up in clinic in 6 weeks", "monitor home blood pressures"];
  const imagingStudies = ["Chest X-ray", "CT chest without contrast", "CT abdomen and pelvis", "Echocardiogram", "Right knee X-ray", "Abdominal ultrasound", "Nuclear stress test"];
  const needles: Record<string, string> = {
    holter: "Holter monitor report: a 6.4 second sinus pause was captured during sleep on 2026-07-19.",
    nodule: "CT chest without contrast 2026-08-02: incidental 4 mm solid pulmonary nodule in the right upper lobe; Fleischner follow-up CT in 12 months.",
    flecainide: "Outside cardiology fax: flecainide was stopped on 2026-09-14 because of QT prolongation.",
    fall: "Presented after a ground-level fall in the bathroom on 2026-10-11; no head strike, no loss of consciousness.",
    zolpidem: "Discharge summary: zolpidem discontinued at discharge on 2026-11-02 due to nighttime confusion.",
  };
  // Plant needles deep in the chart (not at the top or bottom).
  const needleSlots: Record<number, keyof typeof needles> = {
    [Math.floor(noteCount * 0.37)]: "holter",
    [Math.floor(noteCount * 0.58)]: "nodule",
    [Math.floor(noteCount * 0.81)]: "flecainide",
    [Math.floor(noteCount * 0.22)]: "fall",
    [Math.floor(noteCount * 0.69)]: "zolpidem",
  };
  const kindSeq: typeof kinds = [];
  for (const k of kinds) for (let i = 0; i < k.n; i++) kindSeq.push(k);
  while (kindSeq.length < noteCount) kindSeq.push(kinds[2]!);
  for (let i = 0; i < noteCount; i++) {
    // Spread kinds evenly through time so every specialty appears across the timeline.
    const k = kindSeq[(i * 7) % kindSeq.length]!;
    const daysAgo = Math.floor((i / Math.max(1, noteCount - 1)) * 2900) + 1;
    const date = isoAt(daysAgo, Math.floor(rnd() * 600));
    const lines = [
      `${k.kind.toUpperCase()} (SYNTHETIC STRESS TEST)`,
      `Patient: ${STRESS_PATIENT_NAME}   MRN: ${STRESS_MRN}   Date: ${date.slice(0, 10)}`,
      `Author: ${k.author}`,
      "",
    ];
    if (k.kind === "Imaging report") {
      const study = pick(imagingStudies);
      lines.push(`Study: ${study}`, `Findings: ${study} shows no acute abnormality; chronic stable appearance.`, `Impression: ${pick(["No acute findings.", "Stable compared with prior.", "Mild chronic changes only."])}`);
    } else {
      lines.push(
        `Subjective: 72-year-old woman seen for ${pick(complaints)}.`,
        `Objective: BP ${110 + Math.floor(rnd() * 40)}/${60 + Math.floor(rnd() * 25)}, HR ${58 + Math.floor(rnd() * 35)}, lungs clear, no acute distress.`,
        `Assessment: chronic conditions stable.`,
        `Plan: ${pick(plans)}.`,
      );
    }
    const needle = needleSlots[i];
    if (needle) lines.push("", needles[needle]!);
    if (k.kind === "Outside records fax") lines.push("", "Faxed outside record; transcribed for chart review.");
    const text = lines.join("\n");
    const fhirId = `stress-note-${String(i + 1).padStart(4, "0")}`;
    add("DocumentReference", fhirId, {
      status: "current",
      type: { text: k.kind, coding: [{ system: LOINC, code: "11506-3", display: "Progress note" }] },
      category: [{ text: k.kind === "Outside records fax" ? "outside-fax" : "clinical-note" }],
      subject: subj,
      date,
      author: [{ display: k.author }],
      description: k.kind,
      content: [{ attachment: { contentType: "text/plain", title: k.kind, data: Buffer.from(text, "utf8").toString("base64") } }],
    }, date);
  }

  // ---- Labs ----
  const labDefs = [
    { name: "Troponin I.cardiac [Mass/volume] in Serum or Plasma by High sensitivity method", short: "Troponin I", loinc: "89579-7", unit: "ng/L", base: 14, spread: 30 },
    { name: "NT-proBNP", short: "NT-proBNP", loinc: "33762-6", unit: "pg/mL", base: 900, spread: 700 },
    { name: "Creatinine [Mass/volume] in Serum or Plasma", short: "Creatinine", loinc: "2160-0", unit: "mg/dL", base: 1.0, spread: 0.4 },
    { name: "Potassium [Moles/volume] in Serum or Plasma", short: "Potassium", loinc: "2823-3", unit: "mmol/L", base: 4.1, spread: 0.6 },
    { name: "Sodium [Moles/volume] in Serum or Plasma", short: "Sodium", loinc: "2951-2", unit: "mmol/L", base: 139, spread: 4 },
    { name: "Hemoglobin [Mass/volume] in Blood", short: "Hemoglobin", loinc: "718-7", unit: "g/dL", base: 12.4, spread: 1.5 },
    { name: "Platelets [#/volume] in Blood", short: "Platelets", loinc: "777-3", unit: "10*3/uL", base: 230, spread: 60 },
    { name: "INR in Platelet poor plasma by Coagulation assay", short: "INR", loinc: "6301-6", unit: "", base: 1.1, spread: 0.3 },
    { name: "Glucose [Mass/volume] in Serum or Plasma", short: "Glucose", loinc: "2345-7", unit: "mg/dL", base: 105, spread: 30 },
    { name: "Cholesterol in LDL [Mass/volume] in Serum or Plasma", short: "LDL cholesterol", loinc: "13457-7", unit: "mg/dL", base: 88, spread: 25 },
  ];
  // Serial troponin and NT-proBNP around the most recent admission (2026-12-18..20).
  const serial: { def: number; date: string; value: number; high: boolean }[] = [
    { def: 0, date: "2026-12-18T03:10:00Z", value: 18, high: false },
    { def: 0, date: "2026-12-18T06:15:00Z", value: 27, high: false },
    { def: 0, date: "2026-12-18T12:20:00Z", value: 64, high: true },
    { def: 0, date: "2026-12-19T00:05:00Z", value: 51, high: true },
    { def: 0, date: "2026-12-19T12:00:00Z", value: 42, high: true },
    { def: 1, date: "2026-12-18T03:10:00Z", value: 1210, high: true },
    { def: 1, date: "2026-12-20T08:30:00Z", value: 1480, high: true },
  ];
  let labIdx = 0;
  const addLab = (d: (typeof labDefs)[number], date: string, value: number, high: boolean) => {
    labIdx++;
    const fhirId = `stress-lab-${String(labIdx).padStart(4, "0")}`;
    add("Observation", fhirId, {
      status: "final",
      category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory" }] }],
      code: { text: d.short, coding: [{ system: LOINC, code: d.loinc, display: d.name }] },
      subject: subj,
      effectiveDateTime: date,
      valueQuantity: { value, unit: d.unit, system: "http://unitsofmeasure.org", code: d.unit },
      ...(high ? { interpretation: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation", code: "H", display: "High" }], text: "High" }] } : {}),
    }, date);
  };
  for (const s of serial) addLab(labDefs[s.def]!, s.date, s.value, s.high);
  while (labIdx < labCount) {
    // Older serial cardiac markers plus routine labs.
    const d = labIdx % 5 < 2 ? labDefs[labIdx % 2]! : pick(labDefs.slice(2));
    const daysAgo = 5 + Math.floor(rnd() * 2900);
    const raw = d.base + (rnd() - 0.5) * d.spread;
    const value = d.unit === "mg/dL" && d.base < 5 ? Math.round(raw * 100) / 100 : d.base < 5 ? Math.round(raw * 10) / 10 : Math.round(raw);
    addLab(d, isoAt(daysAgo, Math.floor(rnd() * 600)), Math.max(0.1, value), d.short === "Troponin I" ? value > 34 : false);
  }

  // ---- Medications ----
  type Med = { name: string; status: string; date: string; note?: string };
  const meds: Med[] = [
    { name: "Apixaban 5 mg oral tablet", status: "active", date: "2026-08-10", note: "Started 2026-08-10 for atrial fibrillation" },
    { name: "Clopidogrel 75 mg oral tablet", status: "active", date: "2026-11-21", note: "Started 2026-11-21 after RCA stent" },
    { name: "Aspirin 81 mg oral tablet", status: "active", date: "2024-02-01" },
    { name: "Atorvastatin 80 mg oral tablet", status: "active", date: "2026-11-21", note: "Increased from 40 mg to 80 mg on 2026-11-21" },
    { name: "Metoprolol succinate 50 mg oral tablet", status: "active", date: "2026-10-02", note: "Increased from 25 mg to 50 mg on 2026-10-02" },
    { name: "Lisinopril 10 mg oral tablet", status: "active", date: "2023-05-12" },
    { name: "Furosemide 20 mg oral tablet", status: "active", date: "2025-01-20" },
    { name: "Levothyroxine 75 mcg oral tablet", status: "active", date: "2020-03-03" },
    { name: "Zolpidem 5 mg oral tablet", status: "stopped", date: "2026-11-02", note: "Discontinued 2026-11-02 due to nighttime confusion" },
    { name: "Flecainide 50 mg oral tablet", status: "stopped", date: "2026-09-14", note: "Stopped 2026-09-14 due to QT prolongation" },
  ];
  const others = ["Amlodipine 5 mg oral tablet", "Omeprazole 20 mg oral capsule", "Acetaminophen 500 mg oral tablet", "Gabapentin 300 mg oral capsule", "Sertraline 50 mg oral tablet", "Alendronate 70 mg oral tablet", "Calcium carbonate 500 mg oral tablet", "Cholecalciferol 1000 units oral tablet", "Tamsulosin 0.4 mg oral capsule", "Montelukast 10 mg oral tablet", "Cetirizine 10 mg oral tablet", "Docusate 100 mg oral capsule"];
  let m = 0;
  while (meds.length < medCount) {
    const base = others[m % others.length]!;
    const year = 2016 + (m % 9);
    meds.push({ name: base, status: m % 3 === 0 ? "active" : "completed", date: `${year}-${String((m % 12) + 1).padStart(2, "0")}-15` });
    m++;
  }
  meds.forEach((md, i) => {
    add("MedicationRequest", `stress-med-${String(i + 1).padStart(3, "0")}`, {
      status: md.status,
      intent: "order",
      medicationCodeableConcept: { text: md.name },
      subject: subj,
      authoredOn: md.date,
      dosageInstruction: [{ text: "Take as directed" }],
      ...(md.note ? { note: [{ text: md.note }] } : {}),
    }, md.date);
  });

  // ---- Conditions, procedures, allergies ----
  const conditions: [string, string, string][] = [
    ["Non-ST elevation myocardial infarction (NSTEMI)", "active", "2026-12-18"],
    ["Atrial fibrillation", "active", "2026-08-10"],
    ["Coronary artery disease", "active", "2021-04-02"],
    ["Heart failure with reduced ejection fraction", "active", "2026-11-20"],
    ["Essential hypertension", "active", "2012-06-01"],
    ["Hyperlipidemia", "active", "2014-09-09"],
    ["Hypothyroidism", "active", "2018-01-15"],
    ["Osteoarthritis of knee", "active", "2019-07-07"],
    ["Osteoporosis", "active", "2022-02-02"],
    ["Gastroesophageal reflux disease", "active", "2017-03-03"],
  ];
  const condFill = ["Vitamin D deficiency", "Chronic insomnia", "Seasonal allergic rhinitis", "Dry eye syndrome", "Plantar fasciitis", "Hearing loss", "Constipation", "Iron deficiency", "Peripheral neuropathy", "Benign positional vertigo"];
  while (conditions.length < 28) {
    const i = conditions.length - 10;
    conditions.push([`${condFill[i % condFill.length]}${i >= condFill.length ? " (history)" : ""}`, i % 2 ? "resolved" : "active", `${2010 + (i % 14)}-04-10`]);
  }
  conditions.forEach(([name, status, date], i) => {
    add("Condition", `stress-cond-${String(i + 1).padStart(3, "0")}`, {
      clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: status }] },
      code: { text: name },
      subject: subj,
      onsetDateTime: date,
    }, date);
  });

  const procedures: [string, string, string][] = [
    ["Percutaneous coronary intervention with drug-eluting stent to right coronary artery (RCA)", "2026-11-21", "Successful PCI. Drug-eluting stent placed in mid RCA; TIMI 3 flow."],
    ["Left heart catheterization", "2026-11-21", "Mid RCA 90% stenosis; LAD 40% stenosis."],
    ["Transthoracic echocardiogram", "2026-12-19", "LVEF 38%. Mild mitral regurgitation. No pericardial effusion."],
    ["Right total knee arthroplasty", "2023-05-18", "Uncomplicated right total knee replacement."],
    ["Physical therapy evaluation", "2026-10-20", "Physical therapy: gait training with front-wheeled walker; balance exercises."],
  ];
  const procFill = ["Electrocardiogram", "Influenza vaccination administration", "Pulmonary function test", "Bone density scan", "Screening depression assessment", "Wound dressing change", "Intravenous infusion", "Spirometry"];
  while (procedures.length < 27) {
    const i = procedures.length - 5;
    procedures.push([procFill[i % procFill.length]!, `${2015 + (i % 10)}-0${(i % 9) + 1}-12`, "Routine; completed."]);
  }
  procedures.forEach(([name, date, note], i) => {
    add("Procedure", `stress-proc-${String(i + 1).padStart(3, "0")}`, {
      status: "completed",
      code: { text: name },
      subject: subj,
      performedDateTime: date,
      note: [{ text: note }],
    }, date);
  });

  const allergies: [string, string][] = [
    ["Penicillin", "Hives"],
    ["Sulfa drugs", "Rash"],
    ["Iodinated contrast", "Mild itching"],
    ["Latex", "Contact dermatitis"],
    ["Codeine", "Nausea"],
    ["Shellfish", "Lip swelling"],
  ];
  allergies.forEach(([name, reaction], i) => {
    add("AllergyIntolerance", `stress-allergy-${i + 1}`, {
      clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical", code: "active" }] },
      code: { text: name },
      patient: subj,
      reaction: [{ manifestation: [{ text: reaction }] }],
    }, null);
  });

  const breakdown: Record<string, number> = {};
  for (const r of resources) breakdown[r.resourceType] = (breakdown[r.resourceType] ?? 0) + 1;
  return { resources, breakdown, needles };
}

export function fixtureSha256(f: HeavyChartFixture): string {
  return createHash("sha256").update(JSON.stringify(f.resources)).digest("hex");
}

// ---------------------------------------------------------------------------
// Postgres loader (uncapped; includes DocumentReference notes)
// ---------------------------------------------------------------------------

export type LoadedHeavyChart = {
  patientId: string;
  chart: LivePatientChart;
  context: PatientClinicalContext;
  fingerprint: string;
  resourceCounts: Record<string, number>;
};

function decodeNote(r: FhirJson): string {
  const content = Array.isArray(r.content) ? (r.content[0] as FhirJson | undefined) : undefined;
  const att = content?.attachment as FhirJson | undefined;
  const data = typeof att?.data === "string" ? att.data : undefined;
  if (!data) return "";
  try {
    return Buffer.from(data, "base64").toString("utf8");
  } catch {
    return "";
  }
}

const obj = (v: unknown): FhirJson | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as FhirJson) : null);
function display(v: unknown): string | null {
  const c = obj(v);
  if (!c) return null;
  if (typeof c.text === "string" && c.text.trim()) return c.text.trim();
  if (Array.isArray(c.coding)) for (const k of c.coding) {
    const d = obj(k)?.display;
    if (typeof d === "string" && d.trim()) return d.trim();
  }
  return null;
}
function notesOf(r: FhirJson): string {
  return Array.isArray(r.note) ? r.note.map((n) => (typeof obj(n)?.text === "string" ? (obj(n)!.text as string) : "")).filter(Boolean).join(" ") : "";
}
function pill(s: string, max = 30) {
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/** Converts every clinical resource (no per-category caps) into cited chart items. */
export function heavyChartItems(resources: readonly LiveResource[]): ClinicalSourceItem[] {
  const items: ClinicalSourceItem[] = [];
  const counters: Record<string, number> = {};
  const nextId = (p: string) => `${p}-${(counters[p] = (counters[p] ?? 0) + 1)}`;
  for (const row of resources) {
    const r = row.resource;
    const prov = (snippetObj: FhirJson = r) => ({
      kind: "fhir" as const,
      resourceType: row.resourceType,
      fhirId: row.fhirId,
      sourcePath: row.sourcePath ?? undefined,
      snippet: JSON.stringify(snippetObj, null, 2).slice(0, 1500),
    });
    const t = row.resourceType;
    if (t === "Condition") {
      const title = display(r.code) ?? "Unspecified condition";
      items.push({ id: nextId("stress-prob"), citationLabel: `Problem: ${pill(title)}`, category: "problem", source: "fhir", title, status: (display(r.clinicalStatus) ?? "active").toLowerCase(), date: typeof r.onsetDateTime === "string" ? r.onsetDateTime.slice(0, 10) : undefined, provenance: prov() });
    } else if (t === "MedicationRequest" || t === "MedicationStatement") {
      const title = display(r.medicationCodeableConcept) ?? "Medication";
      const sig = Array.isArray(r.dosageInstruction) ? obj(r.dosageInstruction[0])?.text : undefined;
      const change = [notesOf(r), typeof sig === "string" ? sig : ""].filter(Boolean).join(" · ") || undefined;
      const rawDate = [r.authoredOn, r.effectiveDateTime, r.dateAsserted].find((d) => typeof d === "string") as string | undefined;
      items.push({ id: nextId("stress-med"), citationLabel: `Med: ${pill(title)}`, category: "medication", source: "fhir", title, valueText: change, status: typeof r.status === "string" ? r.status.toLowerCase() : "active", date: rawDate?.slice(0, 10), provenance: prov() });
    } else if (t === "AllergyIntolerance") {
      const title = display(r.code) ?? "Documented allergy";
      const reaction = Array.isArray(r.reaction) ? display(obj(r.reaction[0])?.manifestation && Array.isArray(obj(r.reaction[0])!.manifestation) ? (obj(r.reaction[0])!.manifestation as unknown[])[0] : undefined) : null;
      items.push({ id: nextId("stress-allergy"), citationLabel: `Allergy: ${pill(title)}`, category: "allergy", source: "fhir", title: reaction ? `${title} (${reaction})` : title, status: (display(r.clinicalStatus) ?? "active").toLowerCase(), provenance: prov() });
    } else if (t === "Observation") {
      const title = display(r.code) ?? "Observation";
      const vq = obj(r.valueQuantity);
      let valueText = vq && vq.value !== undefined ? `${vq.value}${vq.unit ? ` ${vq.unit}` : ""}` : typeof r.valueString === "string" ? r.valueString : undefined;
      if (!valueText) continue;
      const interp = Array.isArray(r.interpretation) ? display(r.interpretation[0]) : null;
      if (interp && !/normal/i.test(interp)) valueText = `${valueText} (${interp.toUpperCase()})`;
      items.push({ id: nextId("stress-lab"), citationLabel: `Lab: ${pill(title, 22)}`, category: "lab", source: "fhir", title, valueText, date: typeof r.effectiveDateTime === "string" ? r.effectiveDateTime.slice(0, 19) : undefined, status: typeof r.status === "string" ? r.status : "final", provenance: prov() });
    } else if (t === "Procedure" || t === "DiagnosticReport") {
      const title = display(r.code) ?? t;
      const conclusion = typeof r.conclusion === "string" ? r.conclusion : notesOf(r) || undefined;
      const d = [r.performedDateTime, r.effectiveDateTime, r.issued].find((x) => typeof x === "string") as string | undefined;
      items.push({ id: nextId("stress-doc"), citationLabel: `${t === "Procedure" ? "Procedure" : "Report"}: ${pill(title, 22)}`, category: "document", source: "fhir", title, valueText: conclusion, date: d?.slice(0, 10), status: typeof r.status === "string" ? r.status : undefined, provenance: prov() });
    } else if (t === "DocumentReference") {
      const text = decodeNote(r);
      const title = (typeof r.description === "string" && r.description) || display(r.type) || "Clinical note";
      const d = typeof r.date === "string" ? r.date : undefined;
      const author = Array.isArray(r.author) ? obj(r.author[0])?.display : undefined;
      items.push({
        id: nextId("stress-note"),
        citationLabel: `Note: ${pill(title, 22)}`,
        category: "document",
        source: "fhir",
        title: `${title}${typeof author === "string" ? ` — ${author}` : ""}${d ? ` (${d.slice(0, 10)})` : ""}`,
        valueText: text.replace(/\s*\n\s*/g, " ").trim(),
        date: d?.slice(0, 10),
        status: typeof r.status === "string" ? r.status : undefined,
        provenance: prov({ resourceType: t, id: row.fhirId, type: r.type, date: r.date, text }),
      });
    }
  }
  return items;
}

/** Loads one patient's full chart from Postgres (no row cap). Returns null if the patient does not exist. */
export async function loadHeavyChartFromPostgres(db: Db, mrn = STRESS_MRN, sourceSystem = STRESS_SOURCE_SYSTEM): Promise<LoadedHeavyChart | null> {
  const patient = await db.patient.findUnique({
    where: { sourceSystem_sourcePatientId: { sourceSystem, sourcePatientId: mrn } },
    select: { id: true, displayName: true, birthDate: true, gender: true, sourceSystem: true, sourcePatientId: true },
  });
  if (!patient) return null;
  const rows = await db.canonicalResource.findMany({
    where: { patientId: patient.id, duplicateOfId: null },
    orderBy: [{ sourceDate: "desc" }, { fhirId: "asc" }],
    select: { resourceType: true, fhirId: true, resource: true, sourcePath: true, sourceSystem: true, updatedAt: true },
  });
  const resources: LiveResource[] = rows.map((r) => ({
    resourceType: r.resourceType,
    fhirId: r.fhirId,
    resource: r.resource as FhirJson,
    sourcePath: r.sourcePath,
    sourceSystem: r.sourceSystem,
    origin: "postgres",
  }));
  const maxUpdated = rows.reduce((m, r) => Math.max(m, r.updatedAt.getTime()), 0);
  const chart: LivePatientChart = {
    patientKey: patient.id,
    sourceSystem: patient.sourceSystem,
    displayName: patient.displayName ?? STRESS_PATIENT_NAME,
    birthDate: patient.birthDate ? patient.birthDate.toISOString().slice(0, 10) : null,
    gender: patient.gender,
    origin: "postgres",
    resources,
  };
  const context: PatientClinicalContext = {
    patientId: patient.id,
    displayName: chart.displayName,
    mrn: patient.sourcePatientId,
    birthDate: chart.birthDate,
    gender: chart.gender,
    sourceSystem: patient.sourceSystem,
    targetLabel: "OpenEMR / OpenMRS",
    items: heavyChartItems(resources),
    destinationItems: [],
    ocrDocument: null,
  };
  const counts: Record<string, number> = {};
  for (const r of resources) counts[r.resourceType] = (counts[r.resourceType] ?? 0) + 1;
  return { patientId: patient.id, chart, context, fingerprint: `${rows.length}:${maxUpdated}`, resourceCounts: counts };
}

// ---------------------------------------------------------------------------
// Per-patient pre-indexed cache + inverted token index
// ---------------------------------------------------------------------------

export type ChartIndex = {
  items: ClinicalSourceItem[];
  postings: Map<string, number[]>;
  tokenKeys: string[];
  builtAt: number;
  buildMs: number;
  approxBytes: number;
};

function tokens(text: string): string[] {
  return text.split(" ").filter(Boolean);
}

export function buildChartIndex(items: readonly ClinicalSourceItem[]): ChartIndex {
  const t0 = performance.now();
  const postings = new Map<string, number[]>();
  items.forEach((item, idx) => {
    const seen = new Set(tokens(itemText(item)));
    for (const tok of seen) {
      const list = postings.get(tok);
      if (list) list.push(idx);
      else postings.set(tok, [idx]);
    }
  });
  let bytes = 0;
  for (const [k, v] of postings) bytes += k.length * 2 + v.length * 8;
  return { items: [...items], postings, tokenKeys: [...postings.keys()], builtAt: Date.now(), buildMs: performance.now() - t0, approxBytes: bytes };
}

/**
 * Candidate item positions whose indexed tokens could whole-word match any concept term (or synonym)
 * of the question. Always a superset of the items relevantItems() keeps, because a whole-word match
 * (optionally with a plural "s"/"es", or a singular of a plural term) must share a token that starts
 * with, or is a prefix of, some word of the term/synonym.
 */
export function candidatePositions(index: ChartIndex, question: string): Set<number> | null {
  const terms = conceptTerms(question);
  if (terms.length === 0) return null; // generic question: caller scans everything
  const out = new Set<number>();
  const keys = index.tokenKeys;
  for (const term of terms) {
    const variants = [term, ...(SYNONYMS[term] ?? [])];
    if (term.endsWith("s") && term.length > 3) variants.push(term.slice(0, -1));
    for (const v of variants) {
      for (const w of v.toLowerCase().split(/[^a-z0-9+\-]+/).filter(Boolean)) {
        for (const key of keys) {
          if (key.startsWith(w) || w.startsWith(key)) for (const p of index.postings.get(key)!) out.add(p);
        }
      }
    }
  }
  return out;
}

/** Indexed equivalent of relevantItems(): identical results, scoring only candidate items. */
export function indexedRelevantItems(index: ChartIndex, question: string): RelevanceMatch[] {
  const cand = candidatePositions(index, question);
  if (!cand) return relevantItems(question, index.items);
  const items = [...cand].sort((a, b) => a - b).map((i) => index.items[i]!);
  return relevantItems(question, items);
}

type CacheEntry = { fingerprint: string; loaded: LoadedHeavyChart; index: ChartIndex; checkedAt: number };
const cache = new Map<string, CacheEntry>();

export function clearHeavyChartCache(): void {
  cache.clear();
}

export function heavyChartCacheStats(): { patients: number; items: number; indexBytes: number } {
  let items = 0;
  let indexBytes = 0;
  for (const e of cache.values()) {
    items += e.index.items.length;
    indexBytes += e.index.approxBytes;
  }
  return { patients: cache.size, items, indexBytes };
}

/**
 * Returns the cached, pre-indexed chart when warm. The fingerprint (row count + latest updated_at) is
 * re-checked at most once per `revalidateMs`, so warm queries avoid loading ~1,000 JSON rows.
 */
export async function getIndexedChart(
  db: Db,
  opts: { mrn?: string; sourceSystem?: string; revalidateMs?: number; forceReload?: boolean } = {},
): Promise<{ loaded: LoadedHeavyChart; index: ChartIndex; cacheHit: boolean } | null> {
  const mrn = opts.mrn ?? STRESS_MRN;
  const sourceSystem = opts.sourceSystem ?? STRESS_SOURCE_SYSTEM;
  const key = `${sourceSystem}|${mrn}`;
  const revalidateMs = opts.revalidateMs ?? 5000;
  const hit = cache.get(key);
  if (hit && !opts.forceReload && Date.now() - hit.checkedAt < revalidateMs) {
    return { loaded: hit.loaded, index: hit.index, cacheHit: true };
  }
  if (hit && !opts.forceReload) {
    const patient = await db.patient.findUnique({ where: { sourceSystem_sourcePatientId: { sourceSystem, sourcePatientId: mrn } }, select: { id: true } });
    if (patient) {
      const [count, latest] = await Promise.all([
        db.canonicalResource.count({ where: { patientId: patient.id, duplicateOfId: null } }),
        db.canonicalResource.findFirst({ where: { patientId: patient.id, duplicateOfId: null }, orderBy: { updatedAt: "desc" }, select: { updatedAt: true } }),
      ]);
      if (`${count}:${latest?.updatedAt.getTime() ?? 0}` === hit.fingerprint) {
        hit.checkedAt = Date.now();
        return { loaded: hit.loaded, index: hit.index, cacheHit: true };
      }
    }
  }
  const loaded = await loadHeavyChartFromPostgres(db, mrn, sourceSystem);
  if (!loaded) {
    cache.delete(key);
    return null;
  }
  const index = buildChartIndex(loaded.context.items);
  cache.set(key, { fingerprint: loaded.fingerprint, loaded, index, checkedAt: Date.now() });
  return { loaded, index, cacheHit: false };
}

