// Live FHIR R4 snapshot backend for the four specialty Cross-EHR snapshots.
// Loads real FHIR R4 resources from the MediSync Postgres canonical store (canonical_resources)
// and, when configured and reachable, from OpenEMR / OpenMRS FHIR R4 endpoints. Falls back cleanly
// to the built-in synthetic charts when no live source is reachable or no matching patient exists.
// Synthetic data only — zero real PHI.
import { Client } from "pg";
import {
  SNAPSHOT_COMPATIBILITY,
  buildClinicalSnapshot,
  buildSyntheticChestPainSnapshot,
  relativeText,
  conceptLoincCodes,
  conceptText,
  answerSpecialtySnapshotQuestion,
  type SnapshotAnswer,
  type BloodThinnerEntry,
  type ClinicalSnapshot,
  type FhirSourceRecord,
  type SnapshotEvidence,
  type SnapshotPatient,
  type SourceEhr,
  type SpecialtySnapshotId,
} from "./clinical-snapshot";
import {
  buildSyntheticElderlyFallSnapshot,
  buildSyntheticObgynSnapshot,
  buildSyntheticPediatricsSnapshot,
  type BeersMedicationEntry,
  type ElderlyFallSnapshot,
  type ImmunizationPill,
  type JointSurgeryEntry,
  type ObgynSnapshot,
  type PediatricXrayEntry,
  type PediatricsSnapshot,
  type TherapyNoteEntry,
} from "./clinical-specialties";

export type FhirJson = Record<string, unknown>;

export const LIVE_POSTGRES_LABEL = "Live FHIR R4 / Postgres" as const;
export const LIVE_OPENEMR_LABEL = "Live FHIR R4 / OpenEMR" as const;
export const LIVE_OPENMRS_LABEL = "Live FHIR R4 / OpenMRS" as const;
export const SYNTHETIC_FALLBACK_LABEL = "Synthetic fallback" as const;
export type SnapshotDataSourceLabel =
  | typeof LIVE_POSTGRES_LABEL
  | typeof LIVE_OPENEMR_LABEL
  | typeof LIVE_OPENMRS_LABEL
  | typeof SYNTHETIC_FALLBACK_LABEL;

export const LIVE_RESOURCE_TYPES = [
  "Patient",
  "Observation",
  "MedicationRequest",
  "MedicationStatement",
  "Medication",
  "Condition",
  "AllergyIntolerance",
  "Procedure",
  "DocumentReference",
  "DiagnosticReport",
  "Immunization",
] as const;

/** One FHIR resource plus where it came from (exact stored provenance). */
export type LiveResource = {
  resourceType: string;
  fhirId: string;
  resource: FhirJson;
  sourcePath: string | null;
  sourceSystem: string | null;
  origin: "postgres" | "openemr" | "openmrs";
};

export type LivePatientChart = {
  patientKey: string;
  sourceSystem: string;
  displayName: string;
  birthDate: string | null;
  gender: string | null;
  origin: LiveResource["origin"];
  resources: LiveResource[];
};

export type LiveSourceStatus = {
  source: "postgres" | "openemr" | "openmrs";
  configured: boolean;
  reachable: boolean;
  detail: string;
  patients: number;
};

export type LoadedSnapshot<T> = {
  specialty: SpecialtySnapshotId;
  snapshot: T;
  dataSource: SnapshotDataSourceLabel;
  live: boolean;
  patient: { key: string; name: string; sourceSystem: string } | null;
  resourceCounts: Record<string, number>;
  fallbackReason?: string;
};

export type LiveSpecialtySuite = {
  "chest-pain": LoadedSnapshot<ClinicalSnapshot>;
  "elderly-fall": LoadedSnapshot<ElderlyFallSnapshot>;
  obgyn: LoadedSnapshot<ObgynSnapshot>;
  pediatrics: LoadedSnapshot<PediatricsSnapshot>;
  sources: LiveSourceStatus[];
  loadedAt: string;
};

// ---------------------------------------------------------------------------
// Small FHIR helpers
// ---------------------------------------------------------------------------

const rec = (v: unknown): FhirJson | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as FhirJson) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function loincs(r: FhirJson, field = "code"): string[] {
  return conceptLoincCodes(r[field]);
}
function text(r: FhirJson, field = "code"): string {
  return conceptText(r[field]);
}
function primaryText(r: FhirJson, field = "code"): string {
  const c = rec(r[field]);
  return str(c?.text) ?? str(rec(arr(c?.coding)[0])?.display) ?? "";
}
function qty(r: FhirJson): { value: number; unit: string } | null {
  const q = rec(r.valueQuantity);
  if (!q || typeof q.value !== "number") return null;
  return { value: q.value, unit: str(q.unit) ?? str(q.code) ?? "" };
}
function obsDate(r: FhirJson): string {
  return str(r.effectiveDateTime) ?? str(rec(r.effectivePeriod)?.start) ?? str(r.issued) ?? "";
}
function procDate(r: FhirJson): string {
  return (str(r.performedDateTime) ?? str(rec(r.performedPeriod)?.start) ?? "").slice(0, 10);
}
function fmt(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
export function ageOn(birthDate: string | null, asOf: string): number {
  if (!birthDate) return 0;
  const b = new Date(birthDate);
  const a = new Date(asOf);
  let age = a.getUTCFullYear() - b.getUTCFullYear();
  const m = a.getUTCMonth() - b.getUTCMonth();
  if (m < 0 || (m === 0 && a.getUTCDate() < b.getUTCDate())) age -= 1;
  return Math.max(0, age);
}

function sourceEhrFor(r: LiveResource): SourceEhr {
  if (r.origin === "openemr") return "OpenEMR";
  if (r.origin === "openmrs") return "OpenMRS";
  const s = (r.sourceSystem ?? "").toLowerCase();
  if (s.includes("openemr")) return "OpenEMR";
  if (s.includes("openmrs")) return "OpenMRS";
  if (s.includes("epic")) return "Epic";
  if (s.includes("cerner")) return "Oracle Health (Cerner)";
  return "MediSync Postgres";
}

function originLabel(origin: LiveResource["origin"]): SnapshotDataSourceLabel {
  return origin === "openemr" ? LIVE_OPENEMR_LABEL : origin === "openmrs" ? LIVE_OPENMRS_LABEL : LIVE_POSTGRES_LABEL;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
}

function evidence(r: LiveResource, label: string, prefix: string): SnapshotEvidence {
  const ehr = sourceEhrFor(r);
  const detail = originLabel(r.origin) + (r.sourceSystem && r.origin === "postgres" ? " · " + r.sourceSystem : "");
  return {
    id: "snap-live-" + prefix + "-" + r.resourceType.toLowerCase() + "-" + slug(r.fhirId),
    citationLabel: label + " · " + ehr,
    sourceEhr: ehr,
    sourceDetail: detail,
    provenance: {
      kind: "fhir",
      sourceEhr: ehr,
      resourceType: r.resourceType,
      fhirId: r.fhirId,
      sourcePath: r.sourcePath ?? r.resourceType + "/" + r.fhirId,
      snippet: JSON.stringify(r.resource, null, 2),
    },
  };
}

function noteText(r: FhirJson): string {
  const data = str(rec(arr(r.content)[0])?.attachment ? rec(rec(arr(r.content)[0])!.attachment)?.data : undefined);
  if (!data) return "";
  try {
    return Buffer.from(data, "base64").toString("utf8");
  } catch {
    return "";
  }
}

function summarize(ev: SnapshotEvidence[]): { sourceEhr: SourceEhr; details: string[] }[] {
  const map = new Map<SourceEhr, Set<string>>();
  for (const e of ev) {
    if (!map.has(e.sourceEhr)) map.set(e.sourceEhr, new Set());
    if (e.sourceDetail) map.get(e.sourceEhr)!.add(e.sourceDetail);
  }
  return [...map.entries()].map(([sourceEhr, details]) => ({ sourceEhr, details: [...details] }));
}

function dedupeEvidence(ev: (SnapshotEvidence | undefined | null)[]): SnapshotEvidence[] {
  const seen = new Set<string>();
  const out: SnapshotEvidence[] = [];
  for (const e of ev) {
    if (!e || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

function ofType(chart: LivePatientChart, type: string): LiveResource[] {
  return chart.resources.filter((r) => r.resourceType === type);
}

/** Resolve medicationReference -> Medication.code so drug names are available. */
function medName(chart: LivePatientChart, r: FhirJson): string {
  const direct = conceptText(r.medicationCodeableConcept) || str(rec(r.medicationReference)?.display) || "";
  if (direct) return direct.split(" | ")[0]!;
  const ref = str(rec(r.medicationReference)?.reference);
  if (!ref) return "";
  const id = ref.replace(/^Medication\//, "");
  const med = ofType(chart, "Medication").find((m) => m.fhirId === id);
  return med ? primaryText(med.resource) : "";
}

function medSig(r: FhirJson): string {
  return (
    str(rec(arr(r.dosageInstruction)[0])?.text) ??
    str(rec(arr(r.dosage)[0])?.text) ??
    ""
  );
}

function isActiveMed(r: FhirJson): boolean {
  return (str(r.status) ?? "active") === "active";
}

function patientOf(chart: LivePatientChart, asOf: string, presentation: string): SnapshotPatient {
  const sex = chart.gender === "male" ? "M" : chart.gender === "female" ? "F" : chart.gender === "M" || chart.gender === "F" ? chart.gender : "F";
  return {
    name: chart.displayName,
    age: ageOn(chart.birthDate, asOf),
    sex: sex as "M" | "F",
    mrn: chart.patientKey.slice(0, 8).toUpperCase(),
    presentation,
    arrivedAt: asOf,
  };
}

function observations(chart: LivePatientChart, loincList: string[], textRe?: RegExp): LiveResource[] {
  return ofType(chart, "Observation")
    .filter((o) => {
      const st = str(o.resource.status);
      if (st && /cancelled|entered-in-error/.test(st)) return false;
      const c = loincs(o.resource);
      if (c.some((x) => loincList.includes(x))) return true;
      return c.length === 0 && textRe ? textRe.test(text(o.resource)) : false;
    })
    .sort((a, b) => obsDate(b.resource).localeCompare(obsDate(a.resource)));
}

function refText(r: FhirJson): string {
  const rr = rec(arr(r.referenceRange)[0]);
  if (!rr) return "";
  if (str(rr.text)) return str(rr.text)!;
  const low = rec(rr.low)?.value;
  const high = rec(rr.high)?.value;
  if (typeof low === "number" && typeof high === "number") return low + "–" + high;
  if (typeof high === "number") return "< " + high;
  if (typeof low === "number") return "> " + low;
  return "";
}

function flagOf(r: FhirJson): "normal" | "high" | "low" | "abnormal" {
  for (const i of arr(r.interpretation)) {
    for (const c of arr(rec(i)?.coding)) {
      const code = str(rec(c)?.code)?.toUpperCase();
      if (code === "H" || code === "HH") return "high";
      if (code === "L" || code === "LL") return "low";
      if (code === "A") return "abnormal";
    }
  }
  const q = qty(r);
  const rr = rec(arr(r.referenceRange)[0]);
  const low = rec(rr?.low)?.value;
  const high = rec(rr?.high)?.value;
  if (q && typeof high === "number" && q.value > high) return "high";
  if (q && typeof low === "number" && q.value < low) return "low";
  return "normal";
}

// ---------------------------------------------------------------------------
// Chest Pain — reuse the FHIR extractor, fed with live resources
// ---------------------------------------------------------------------------

export function buildLiveChestPainSnapshot(chart: LivePatientChart, asOf: string): ClinicalSnapshot {
  const fhir: FhirSourceRecord[] = chart.resources
    .filter((r) => r.resourceType !== "Patient" && r.resourceType !== "Medication")
    .map((r) => {
      let resource = r.resource;
      if ((r.resourceType === "MedicationRequest" || r.resourceType === "MedicationStatement") && !resource.medicationCodeableConcept) {
        const name = medName(chart, resource);
        if (name) resource = { ...resource, medicationCodeableConcept: { text: name } };
      }
      return {
        sourceEhr: sourceEhrFor(r),
        sourceDetail: originLabel(r.origin) + (r.sourcePath ? " · " + r.sourcePath : ""),
        resource,
      };
    });
  const snap = buildClinicalSnapshot({
    complaint: "chest-pain",
    patient: patientOf(chart, asOf, "Chest pain workup (live FHIR chart)"),
    asOf,
    fhir,
    ocr: [],
  });

  // Synthea-style charts record echocardiography as a Procedure without a DiagnosticReport.
  if (snap.echocardiogram.evidence.length === 0) {
    const echoProc = ofType(chart, "Procedure")
      .filter((p) => /echocardiogra/i.test(text(p.resource)) && !/teeth|dental/i.test(text(p.resource)))
      .sort((a, b) => procDate(b.resource).localeCompare(procDate(a.resource)))[0];
    if (echoProc) {
      const date = procDate(echoProc.resource);
      const ev = evidence(echoProc, "Echocardiography procedure", "cp");
      snap.echocardiogram = {
        ...snap.echocardiogram,
        date: date || null,
        relativeText: date ? relativeText(date, asOf) : null,
        headline: "Echo performed",
        headlineSub: "no report text in FHIR Procedure",
        findings: [{ text: "LVEF / findings not documented in the available chart." }],
        evidence: [ev],
      };
      snap.evidence = dedupeEvidence([...snap.evidence, ev]);
      const src = snap.sources.find((s) => s.sourceEhr === ev.sourceEhr);
      if (src) {
        if (!src.domains.includes("echocardiogram")) src.domains.push("echocardiogram");
      } else {
        snap.sources.push({ sourceEhr: ev.sourceEhr, details: ev.sourceDetail ? [ev.sourceDetail] : [], domains: ["echocardiogram"] });
      }
    }
  }
  // Keep exact stored source paths in provenance.
  const byId = new Map(chart.resources.map((r) => [r.resourceType + "/" + r.fhirId, r]));
  for (const e of snap.evidence) {
    if (e.provenance.kind !== "fhir") continue;
    const live = byId.get(e.provenance.resourceType + "/" + e.provenance.fhirId);
    if (live?.sourcePath) e.provenance.sourcePath = live.sourcePath;
  }
  return snap;
}

// ---------------------------------------------------------------------------
// Elderly Fall
// ---------------------------------------------------------------------------

const BEERS: { re: RegExp; label: string; severity: "high" | "watch"; rationale: string }[] = [
  { re: /diphenhydramine/i, label: "Beers Criteria · Strong Anticholinergic", severity: "high", rationale: "High anticholinergic burden causes sedation, confusion, and postural instability." },
  { re: /\b(zolpidem|zaleplon|eszopiclone)\b/i, label: "Beers Criteria · High Fall Risk · Sedative-Hypnotic", severity: "high", rationale: "Nonbenzodiazepine hypnotic increases nocturnal falls, delirium, and hip fracture risk." },
  { re: /\b(lorazepam|diazepam|alprazolam|clonazepam|temazepam)\b/i, label: "Beers Criteria · Benzodiazepine · Delirium/Fall Risk", severity: "high", rationale: "Benzodiazepines are strongly discouraged by AGS Beers Criteria in older adults." },
  { re: /\b(oxycodone|hydrocodone|morphine|hydromorphone|tramadol|codeine)\b/i, label: "Beers Criteria caution · Opioid · Fall Risk", severity: "watch", rationale: "Opioids increase sedation and fall risk in older adults." },
  { re: /\b(lisinopril|losartan|amlodipine|carvedilol|metoprolol|hydrochlorothiazide|furosemide|atenolol)\b/i, label: "Orthostatic Hypotension Watch", severity: "watch", rationale: "Antihypertensive — check orthostatic blood pressures after a fall." },
];

const THINNER_RE = /\b(apixaban|eliquis|rivaroxaban|xarelto|dabigatran|pradaxa|edoxaban|warfarin|coumadin|jantoven|enoxaparin|lovenox|heparin|clopidogrel|plavix|ticagrelor|brilinta|prasugrel|aspirin)\b/i;

function thinnerClass(name: string): { drugClass: BloodThinnerEntry["drugClass"]; classLabel: string } {
  if (/apixaban|eliquis|rivaroxaban|xarelto|dabigatran|pradaxa|edoxaban/i.test(name)) return { drugClass: "DOAC", classLabel: "DOAC anticoagulant" };
  if (/warfarin|coumadin|jantoven/i.test(name)) return { drugClass: "VKA", classLabel: "Vitamin K antagonist" };
  if (/enoxaparin|lovenox|heparin/i.test(name)) return { drugClass: "heparin", classLabel: "Heparin anticoagulant" };
  if (/clopidogrel|plavix|ticagrelor|brilinta|prasugrel/i.test(name)) return { drugClass: "P2Y12", classLabel: "P2Y12 antiplatelet" };
  if (/aspirin/i.test(name)) return { drugClass: "aspirin", classLabel: "Antiplatelet" };
  return { drugClass: "other", classLabel: "Antithrombotic" };
}

function activeMeds(chart: LivePatientChart): { r: LiveResource; name: string; date: string }[] {
  const out: { r: LiveResource; name: string; date: string }[] = [];
  for (const r of [...ofType(chart, "MedicationRequest"), ...ofType(chart, "MedicationStatement")]) {
    if (!isActiveMed(r.resource)) continue;
    const name = medName(chart, r.resource);
    if (!name) continue;
    out.push({ r, name, date: (str(r.resource.authoredOn) ?? str(r.resource.dateAsserted) ?? str(rec(r.resource.effectivePeriod)?.start) ?? "").slice(0, 10) });
  }
  // Keep the latest active order per drug name.
  const latest = new Map<string, { r: LiveResource; name: string; date: string }>();
  for (const m of out.sort((a, b) => b.date.localeCompare(a.date))) {
    const key = m.name.toLowerCase();
    if (!latest.has(key)) latest.set(key, m);
  }
  return [...latest.values()];
}

function missingEvidence(chart: LivePatientChart, prefix: string, what: string): SnapshotEvidence {
  const p = ofType(chart, "Patient")[0] ?? chart.resources[0]!;
  return evidence(p, "Not documented: " + what, prefix);
}

export function buildLiveElderlyFallSnapshot(chart: LivePatientChart, asOf: string): ElderlyFallSnapshot {
  const meds = activeMeds(chart);
  const bloodThinners: BloodThinnerEntry[] = meds
    .filter((m) => THINNER_RE.test(m.name))
    .map((m) => {
      const cls = thinnerClass(m.name);
      return {
        id: "bt-live-" + slug(m.r.fhirId),
        name: m.name,
        sig: medSig(m.r.resource),
        ...cls,
        evidence: evidence(m.r, m.name, "fall"),
      };
    });
  const inrObs = observations(chart, ["6301-6", "34714-6", "38875-1"], /\bINR\b|international normalized/i).find((o) => qty(o.resource));
  const inrQ = inrObs ? qty(inrObs.resource) : null;
  const inrSummary: ElderlyFallSnapshot["inrSummary"] = inrObs && inrQ
    ? {
        value: "INR " + fmt(inrQ.value),
        target: refText(inrObs.resource) ? "ref " + refText(inrObs.resource) : "target per indication",
        date: obsDate(inrObs.resource).slice(0, 10),
        loinc: loincs(inrObs.resource)[0] ?? "6301-6",
        evidence: evidence(inrObs, "INR", "fall"),
      }
    : {
        value: "Not documented",
        target: "No INR result in available chart",
        date: "",
        loinc: "6301-6",
        evidence: missingEvidence(chart, "fall", "INR"),
      };

  const medications: BeersMedicationEntry[] = [];
  for (const m of meds) {
    const b = BEERS.find((x) => x.re.test(m.name));
    if (!b) continue;
    medications.push({
      id: "beers-live-" + slug(m.r.fhirId),
      name: m.name,
      sig: medSig(m.r.resource),
      beersCriteria: /Beers/.test(b.label),
      flagLabel: b.label,
      severity: b.severity,
      rationale: b.rationale,
      evidence: evidence(m.r, m.name, "fall"),
    });
  }
  medications.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1));

  const therapyNotes: TherapyNoteEntry[] = [];
  for (const d of ofType(chart, "DocumentReference")) {
    const t = noteText(d.resource);
    const pt = /physical therapy/i.test(t);
    const ot = /occupational therapy/i.test(t);
    if (!pt && !ot) continue;
    const date = (str(d.resource.date) ?? "").slice(0, 10);
    const lines = t.split(/\r?\n/).map((l) => l.replace(/^[-*•]\s*/, "").trim()).filter((l) => /therapy|walker|assist|gait|balance|transfer|ADL/i.test(l));
    therapyNotes.push({
      id: "note-live-" + slug(d.fhirId),
      discipline: pt ? "PT" : "OT",
      title: pt ? "Physical Therapy (PT)" : "Occupational Therapy (OT)",
      date,
      relativeText: date ? relativeText(date, asOf) : "",
      highlights: lines.slice(0, 3),
      evidence: evidence(d, "Therapy note", "fall"),
    });
  }

  const surgeries: JointSurgeryEntry[] = [];
  for (const p of ofType(chart, "Procedure")) {
    const name = primaryText(p.resource);
    if (!/arthroplast|joint replacement|hip replacement|knee replacement|cataract/i.test(name)) continue;
    const laterality: JointSurgeryEntry["laterality"] = /bilateral/i.test(name) ? "Bilateral" : /left/i.test(name) ? "Left" : "Right";
    surgeries.push({
      id: "joint-live-" + slug(p.fhirId),
      name,
      date: procDate(p.resource).slice(0, 4),
      laterality,
      jointTag: /knee/i.test(name) ? laterality + " Knee" : /hip/i.test(name) ? laterality + " Hip" : laterality,
      prosthetic: /arthroplast|replacement/i.test(name),
      evidence: evidence(p, name, "fall"),
    });
  }

  const anticoag = bloodThinners.filter((b) => ["DOAC", "VKA", "heparin"].includes(b.drugClass));
  const safety: ElderlyFallSnapshot["bloodThinnerSafety"] = bloodThinners.length
    ? {
        level: anticoag.length ? "critical" : "warning",
        text:
          "On " + bloodThinners.map((b) => b.name).join(" + ") +
          (inrQ ? " (" + inrSummary.value + ")" : "") +
          " — assess intracranial hemorrhage and surgical bleeding risk after a fall.",
      }
    : { level: "info", text: "No active blood thinners found in the available chart." };

  const ev = dedupeEvidence([
    ...bloodThinners.map((b) => b.evidence),
    inrObs ? inrSummary.evidence : null,
    ...medications.map((m) => m.evidence),
    ...therapyNotes.map((t) => t.evidence),
    ...surgeries.map((s) => s.evidence),
  ]);
  return {
    complaint: "elderly-fall",
    complaintLabel: "Elderly Fall (Geriatrics / ED)",
    patient: patientOf(chart, asOf, "Ground-level fall workup (live FHIR chart)"),
    inrSummary,
    bloodThinners,
    bloodThinnerSafety: safety,
    medications,
    therapyNotes,
    surgeries,
    sources: summarize(ev),
    compatibility: SNAPSHOT_COMPATIBILITY,
    evidence: ev,
  };
}

// ---------------------------------------------------------------------------
// OB/GYN
// ---------------------------------------------------------------------------

export function buildLiveObgynSnapshot(chart: LivePatientChart, asOf: string): ObgynSnapshot {
  const abo = observations(chart, ["883-9", "882-1"], /abo group/i)[0];
  const rh = observations(chart, ["10331-7", "1305-2"], /rh \[type\]/i)[0];
  const abScreen = observations(chart, ["890-4", "1018-1"], /antibody screen/i)[0];
  const valText = (o?: LiveResource) =>
    o ? str(o.resource.valueString) ?? primaryText({ code: o.resource.valueCodeableConcept }) ?? "" : "";
  const aboText = valText(abo);
  const rhText = valText(rh);
  const rhNegative = /neg/i.test(rhText) || /negative|\bO-|\bA-|\bB-|AB-/i.test(aboText);
  const bloodSrc = abo ?? rh;
  const bloodType: ObgynSnapshot["bloodType"] = bloodSrc
    ? {
        aboRh: [aboText, rhText ? "Rh " + rhText : ""].filter(Boolean).join(" ") || "Blood type recorded",
        antibodyScreen: abScreen ? valText(abScreen) || "recorded" : "Not documented",
        rhNegative,
        loinc: [abo ? loincs(abo.resource)[0] : null, rh ? loincs(rh.resource)[0] : null].filter(Boolean).join(" / ") || "883-9",
        date: obsDate(bloodSrc.resource).slice(0, 10),
        safetyBanner: rhNegative
          ? "Rh-negative: confirm RhoGAM eligibility for bleeding, procedures, or 28w gestation."
          : rhText || /\+|pos/i.test(aboText)
            ? "Rh-positive."
            : "Rh status not documented.",
        evidence: evidence(bloodSrc, "Blood type", "ob"),
      }
    : {
        aboRh: "Not documented",
        antibodyScreen: "Not documented",
        rhNegative: false,
        loinc: "883-9",
        date: "",
        safetyBanner: "Blood type / Rh not documented in the available chart.",
        evidence: missingEvidence(chart, "ob", "blood type"),
      };

  const lmpObs = observations(chart, ["8665-2"], /last menstrual period/i)[0];
  const lmpDate = lmpObs ? (str(lmpObs.resource.valueDateTime) ?? obsDate(lmpObs.resource)).slice(0, 10) : "";
  const lmp: ObgynSnapshot["lmp"] = lmpObs
    ? {
        date: lmpDate,
        relativeText: lmpDate ? relativeText(lmpDate, asOf) : "",
        cycleNote: "",
        gestationalContext: "Confirm quantitative β-hCG / gestational dating",
        loinc: loincs(lmpObs.resource)[0] ?? "8665-2",
        evidence: evidence(lmpObs, "LMP", "ob"),
      }
    : {
        date: "Not documented",
        relativeText: "",
        cycleNote: "",
        gestationalContext: "LMP not documented in the available chart.",
        loinc: "8665-2",
        evidence: missingEvidence(chart, "ob", "LMP"),
      };

  const tvusRes = [
    ...ofType(chart, "DiagnosticReport").filter((d) => /ultrasound|sonogra|transvaginal/i.test(text(d.resource)) && /pelvi|transvag|ovar|uter/i.test(text(d.resource) + " " + (str(d.resource.conclusion) ?? ""))),
    ...ofType(chart, "Procedure").filter((p) => /ultrasound|sonogra/i.test(text(p.resource)) && /pelvi|transvag/i.test(text(p.resource))),
  ].sort((a, b) => (obsDate(b.resource) || procDate(b.resource)).localeCompare(obsDate(a.resource) || procDate(a.resource)))[0];
  const tvusDate = tvusRes ? (obsDate(tvusRes.resource) || procDate(tvusRes.resource)).slice(0, 10) : "";
  const tvusConclusion = tvusRes ? str(tvusRes.resource.conclusion) ?? "" : "";
  const tvus: ObgynSnapshot["tvus"] = tvusRes
    ? {
        date: tvusDate,
        relativeText: tvusDate ? relativeText(tvusDate, asOf) : "",
        headline: tvusConclusion.split(/[.;]/)[0]?.trim() || primaryText(tvusRes.resource),
        headlineSub: tvusConclusion ? "" : "no report text in FHIR " + tvusRes.resourceType,
        findings: tvusConclusion
          ? tvusConclusion.split(/\s*;\s*|\.\s+/).map((s) => s.trim()).filter(Boolean).map((t) => ({ text: t }))
          : [{ text: "Findings not documented in the available chart." }],
        evidence: evidence(tvusRes, "Pelvic ultrasound", "ob"),
      }
    : {
        date: "",
        relativeText: "",
        headline: "Not documented",
        headlineSub: "No pelvic ultrasound in the available chart",
        findings: [],
        evidence: missingEvidence(chart, "ob", "pelvic ultrasound"),
      };

  const pap = observations(chart, ["10524-7", "47527-7", "47528-5", "33717-0"], /pap smear|cytology|cervical/i)[0];
  const hpv = observations(chart, ["21440-3", "77379-6", "77399-4", "75694-0"], /hpv/i)[0];
  const papVal = pap ? valText(pap) || (qty(pap.resource) ? fmt(qty(pap.resource)!.value) : "") : "";
  const papDate = pap ? obsDate(pap.resource).slice(0, 10) : "";
  const papSmear: ObgynSnapshot["papSmear"] = pap
    ? {
        date: papDate,
        cytology: papVal || primaryText(pap.resource),
        cytologyDetail: primaryText(pap.resource),
        hpvCoTest: hpv ? "HPV: " + (valText(hpv) || "recorded") : "HPV co-test not documented",
        nextDue: "",
        evidence: evidence(pap, "Pap smear", "ob"),
      }
    : {
        date: "",
        cytology: "Not documented",
        cytologyDetail: "No Pap smear in the available chart",
        hpvCoTest: hpv ? "HPV: " + (valText(hpv) || "recorded") : "HPV co-test not documented",
        nextDue: "",
        evidence: hpv ? evidence(hpv, "HPV", "ob") : missingEvidence(chart, "ob", "Pap smear"),
      };

  const stiDefs: { name: string; loinc: string[]; re: RegExp }[] = [
    { name: "Chlamydia", loinc: ["21613-5", "43304-5", "50387-0"], re: /chlamydia/i },
    { name: "Gonorrhea", loinc: ["21612-7", "43305-2", "50388-8"], re: /neisseria gonorrhoeae|gonorrh/i },
    { name: "HIV 4th-gen", loinc: ["56888-1", "75622-1", "7917-8"], re: /\bHIV\b/i },
    { name: "Syphilis RPR", loinc: ["20507-0", "5292-8", "31147-2"], re: /reagin|syphilis|\bRPR\b/i },
    { name: "Hep B sAg", loinc: ["5196-1", "5195-3"], re: /hepatitis b.*surface antigen/i },
  ];
  const stiResults: ObgynSnapshot["stiPanel"]["results"] = [];
  let stiSrc: LiveResource | undefined;
  let stiDate = "";
  for (const d of stiDefs) {
    const o = observations(chart, d.loinc, d.re)[0];
    if (!o) continue;
    const v = valText(o) || (qty(o.resource) ? fmt(qty(o.resource)!.value) : "recorded");
    stiResults.push({ name: d.name, result: v, status: /pos|reactive/i.test(v) && !/non-?reactive|negative/i.test(v) ? "positive" : "negative" });
    if (!stiSrc || obsDate(o.resource) > stiDate) {
      stiSrc = o;
      stiDate = obsDate(o.resource);
    }
  }
  const stiPanel: ObgynSnapshot["stiPanel"] = stiSrc
    ? {
        date: stiDate.slice(0, 10),
        relativeText: relativeText(stiDate, asOf),
        results: stiResults,
        evidence: evidence(stiSrc, "STI panel", "ob"),
      }
    : { date: "", relativeText: "", results: [], evidence: missingEvidence(chart, "ob", "STI panel") };

  const hgbAll = observations(chart, ["718-7"], /^hemoglobin \[mass/i).filter((o) => qty(o.resource));
  const hgb = hgbAll[0];
  const hgbPrev = hgbAll[1];
  const hct = observations(chart, ["4544-3", "20570-8"], /hematocrit/i)[0];
  const mcv = observations(chart, ["787-2"], /mcv/i)[0];
  const hq = hgb ? qty(hgb.resource) : null;
  const pq = hgbPrev ? qty(hgbPrev.resource) : null;
  const mcvQ = mcv ? qty(mcv.resource) : null;
  const delta = hq && pq ? round2(hq.value - pq.value) : null;
  const hemoglobin: ObgynSnapshot["hemoglobin"] = hgb && hq
    ? {
        title: "Last Hemoglobin",
        loinc: loincs(hgb.resource)[0] ?? "718-7",
        valueDisplay: fmt(hq.value) + " " + hq.unit,
        flag: flagOf(hgb.resource),
        referenceText: refText(hgb.resource) || "not stated",
        hctDisplay: hct && qty(hct.resource) ? "Hct " + fmt(round2(qty(hct.resource)!.value)) + "%" : "Hct not documented",
        mcvDisplay: mcvQ ? "MCV " + fmt(round2(mcvQ.value)) + " " + mcvQ.unit + (mcvQ.value < 80 ? " (microcytic)" : "") : "MCV not documented",
        previousDisplay: pq ? fmt(pq.value) + " " + pq.unit : "no prior result",
        intervalText: hgbPrev ? relativeText(obsDate(hgbPrev.resource), obsDate(hgb.resource)) : "",
        deltaText: delta !== null ? "Δ " + (delta > 0 ? "+" : delta < 0 ? "−" : "±") + fmt(Math.abs(delta)) + " " + hq.unit : "",
        trend: delta === null || delta === 0 ? "stable" : delta < 0 ? "falling" : "rising",
        evidence: evidence(hgb, "Hemoglobin", "ob"),
        previousEvidence: hgbPrev ? evidence(hgbPrev, "Previous hemoglobin", "ob") : evidence(hgb, "Hemoglobin", "ob"),
      }
    : {
        title: "Last Hemoglobin",
        loinc: "718-7",
        valueDisplay: "Not documented",
        flag: "normal",
        referenceText: "",
        hctDisplay: "",
        mcvDisplay: "",
        previousDisplay: "",
        intervalText: "",
        deltaText: "",
        trend: "stable",
        evidence: missingEvidence(chart, "ob", "hemoglobin"),
        previousEvidence: missingEvidence(chart, "ob", "hemoglobin"),
      };

  const ev = dedupeEvidence([
    bloodSrc ? bloodType.evidence : null,
    lmpObs ? lmp.evidence : null,
    tvusRes ? tvus.evidence : null,
    pap || hpv ? papSmear.evidence : null,
    stiSrc ? stiPanel.evidence : null,
    hgb ? hemoglobin.evidence : null,
    hgbPrev ? hemoglobin.previousEvidence : null,
  ]);
  return {
    complaint: "obgyn",
    complaintLabel: "OB/GYN Instant Snapshot",
    patient: patientOf(chart, asOf, "OB/GYN consult (live FHIR chart)"),
    bloodType,
    lmp,
    tvus,
    papSmear,
    stiPanel,
    hemoglobin,
    sources: summarize(ev),
    compatibility: SNAPSHOT_COMPATIBILITY,
    evidence: ev,
  };
}

// ---------------------------------------------------------------------------
// Pediatrics
// ---------------------------------------------------------------------------

const CVX: { re: RegExp; vaccine: string }[] = [
  { re: /dtap|diphtheria.*pertussis/i, vaccine: "DTaP" },
  { re: /\bipv\b|polio/i, vaccine: "IPV" },
  { re: /\bmmr\b|measles/i, vaccine: "MMR" },
  { re: /varicella/i, vaccine: "Varicella" },
  { re: /hep b/i, vaccine: "Hep B" },
  { re: /pneumococcal|pcv/i, vaccine: "PCV" },
  { re: /\bhib\b/i, vaccine: "Hib" },
  { re: /rotavirus/i, vaccine: "Rotavirus" },
  { re: /influenza/i, vaccine: "Influenza" },
  { re: /tdap/i, vaccine: "Tdap" },
  { re: /hpv/i, vaccine: "HPV" },
  { re: /meningococcal/i, vaccine: "MenACWY" },
  { re: /hep a/i, vaccine: "Hep A" },
];

export function buildLivePediatricsSnapshot(chart: LivePatientChart, asOf: string): PediatricsSnapshot {
  const imms = ofType(chart, "Immunization").filter((i) => (str(i.resource.status) ?? "completed") === "completed");
  const groups = new Map<string, { count: number; last: string; r: LiveResource }>();
  for (const i of imms) {
    const name = primaryText(i.resource, "vaccineCode") || text(i.resource, "vaccineCode");
    const vaccine = CVX.find((c) => c.re.test(name))?.vaccine ?? name;
    const date = (str(i.resource.occurrenceDateTime) ?? "").slice(0, 10);
    const g = groups.get(vaccine);
    if (!g) groups.set(vaccine, { count: 1, last: date, r: i });
    else {
      g.count += 1;
      if (date > g.last) {
        g.last = date;
        g.r = i;
      }
    }
  }
  const flu = groups.get("Influenza");
  const fluCurrent = flu ? flu.last >= String(Number(asOf.slice(0, 4)) - (Number(asOf.slice(5, 7)) >= 8 ? 0 : 1)) + "-08-01" : false;
  const pills: ImmunizationPill[] = [...groups.entries()].map(([vaccine, g]) => ({
    vaccine: vaccine === "Influenza" ? "Influenza" : vaccine,
    series: vaccine === "Influenza" ? (fluCurrent ? "current season ✓" : "last " + g.last) : g.count + " dose" + (g.count === 1 ? "" : "s"),
    status: vaccine === "Influenza" && !fluCurrent ? "due" : "up-to-date",
  }));
  const immSrc = imms.sort((a, b) => (str(b.resource.occurrenceDateTime) ?? "").localeCompare(str(a.resource.occurrenceDateTime) ?? ""))[0];
  const due = pills.filter((p) => p.status === "due").map((p) => p.vaccine);
  const vaccinations: PediatricsSnapshot["vaccinations"] = {
    summary: imms.length
      ? imms.length + " immunizations recorded" + (due.length ? " · " + due.join(", ") + " due" : " · influenza current")
      : "No immunizations documented in the available chart",
    registryLabel: originLabel(chart.origin) + " · Immunization",
    pills,
    evidence: immSrc ? evidence(immSrc, "Immunizations", "peds") : missingEvidence(chart, "peds", "immunizations"),
  };

  const xraySrc = [
    ...ofType(chart, "DiagnosticReport").filter((d) => /x-?ray|radiograph|chest pa|radiology/i.test(text(d.resource))),
    ...ofType(chart, "Procedure").filter((p) => /x-?ray|radiograph/i.test(text(p.resource))),
  ];
  const xrays: PediatricXrayEntry[] = xraySrc
    .map((x) => {
      const date = (obsDate(x.resource) || procDate(x.resource)).slice(0, 10);
      return {
        id: "xray-live-" + slug(x.fhirId),
        title: primaryText(x.resource),
        date,
        relativeText: date ? relativeText(date, asOf) : "",
        impression: str(x.resource.conclusion) ?? "Impression not documented in the available chart.",
        evidence: evidence(x, "X-ray", "peds"),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));

  const wt = observations(chart, ["29463-7", "3141-9"], /body weight/i).find((o) => qty(o.resource));
  const wq = wt ? qty(wt.resource) : null;
  const kg = wq ? (/(^|\b)(lb|\[lb_av\]|lbs)/i.test(wq.unit) ? wq.value / 2.20462 : wq.value) : 0;
  const allergyRes = ofType(chart, "AllergyIntolerance").filter((a) => !/allergic disposition/i.test(text(a.resource)));
  const allergy = allergyRes.find((a) => /penicillin|amoxicillin/i.test(text(a.resource))) ?? allergyRes[0];
  const reaction = allergy
    ? arr(allergy.resource.reaction)
        .flatMap((r) => arr(rec(r)?.manifestation).map((m) => primaryText({ code: m })))
        .filter(Boolean)
        .filter((v, i, a) => a.indexOf(v) === i)
        .join(", ")
    : "";
  const substance = allergy ? primaryText(allergy.resource).replace(/\s*\((substance|organism)\)\s*$/i, "") : "";
  const high = allergy ? /high/i.test(str(allergy.resource.criticality) ?? "") : false;
  const meds = activeMeds(chart).filter((m) => !/fluoride/i.test(m.name));
  const activeMed = meds.sort((a, b) => b.date.localeCompare(a.date))[0];

  const weightAllergiesMeds: PediatricsSnapshot["weightAllergiesMeds"] = {
    weightKg: round2(kg),
    weightLb: round2(kg * 2.20462),
    weightDate: wt ? obsDate(wt.resource).slice(0, 10) : "",
    dosingHint: kg
      ? "Weight-based dosing: Acetaminophen " + Math.round(kg * 15) + " mg (15 mg/kg) · Ibuprofen " + Math.round(kg * 10) + " mg (10 mg/kg)"
      : "Weight not documented — confirm before weight-based dosing",
    weightEvidence: wt ? evidence(wt, "Body weight", "peds") : missingEvidence(chart, "peds", "weight"),
    allergy: allergy
      ? {
          substance,
          reaction: reaction || "reaction not documented",
          severity: high ? "high" : "moderate",
          warning: "Documented allergy to " + substance + (reaction ? " (" + reaction + ")" : "") + " — review before prescribing.",
          evidence: evidence(allergy, "Allergy: " + substance, "peds"),
        }
      : {
          substance: "No known allergies documented",
          reaction: "",
          severity: "moderate",
          warning: "",
          evidence: missingEvidence(chart, "peds", "allergies"),
        },
    activeMed: activeMed
      ? {
          name: activeMed.name,
          sig: medSig(activeMed.r.resource),
          indication: conceptText(arr(activeMed.r.resource.reasonCode)[0]),
          evidence: evidence(activeMed.r, activeMed.name, "peds"),
        }
      : {
          name: "No active medications documented",
          sig: "",
          indication: "",
          evidence: missingEvidence(chart, "peds", "active medications"),
        },
  };

  const ev = dedupeEvidence([
    immSrc ? vaccinations.evidence : null,
    ...xrays.map((x) => x.evidence),
    wt ? weightAllergiesMeds.weightEvidence : null,
    allergy ? weightAllergiesMeds.allergy.evidence : null,
    activeMed ? weightAllergiesMeds.activeMed.evidence : null,
  ]);
  return {
    complaint: "pediatrics",
    complaintLabel: "Pediatrics Instant Snapshot",
    patient: patientOf(chart, asOf, "Pediatric visit (live FHIR chart)"),
    vaccinations,
    xrays,
    weightAllergiesMeds,
    sources: summarize(ev),
    compatibility: SNAPSHOT_COMPATIBILITY,
    evidence: ev,
  };
}

// ---------------------------------------------------------------------------
// Matching live patients to specialties
// ---------------------------------------------------------------------------

export const SPECIALTY_IDS: SpecialtySnapshotId[] = ["chest-pain", "elderly-fall", "obgyn", "pediatrics"];

export function matchScore(specialty: SpecialtySnapshotId, chart: LivePatientChart, asOf: string): number {
  const age = ageOn(chart.birthDate, asOf);
  const female = chart.gender === "female";
  switch (specialty) {
    case "chest-pain": {
      const ntp = observations(chart, ["33762-6", "33763-4"], /nt-?probnp/i).length;
      const trop = observations(chart, ["89579-7", "67151-1", "10839-9", "6598-7", "48425-3", "76399-5"], /troponin/i).length;
      if (!ntp && !trop) return 0;
      return 10 + (ntp ? 5 : 0) + (trop ? 5 : 0);
    }
    case "elderly-fall":
      return age >= 65 ? 10 + age / 100 : 0;
    case "obgyn":
      return female && age >= 18 && age <= 55 ? 10 + (age <= 45 ? 2 : 0) + (observations(chart, ["718-7"]).length ? 1 : 0) : 0;
    case "pediatrics":
      return chart.birthDate && age < 18 ? 10 + (ofType(chart, "Immunization").length ? 2 : 0) : 0;
  }
}

export function pickPatient(
  specialty: SpecialtySnapshotId,
  charts: LivePatientChart[],
  asOf: string,
  patientKey?: string,
): LivePatientChart | null {
  if (patientKey) {
    return charts.find((c) => c.patientKey === patientKey || c.displayName.toLowerCase() === patientKey.toLowerCase()) ?? null;
  }
  let best: LivePatientChart | null = null;
  let bestScore = 0;
  for (const c of charts) {
    // Isolated stress-test patients are only used when explicitly requested by key/name.
    if (c.sourceSystem === "stress-test") continue;
    const s = matchScore(specialty, c, asOf);
    if (s > bestScore) {
      best = c;
      bestScore = s;
    }
  }
  return best;
}

export function buildLiveSpecialtySnapshot(
  specialty: SpecialtySnapshotId,
  chart: LivePatientChart,
  asOf: string,
): ClinicalSnapshot | ElderlyFallSnapshot | ObgynSnapshot | PediatricsSnapshot {
  switch (specialty) {
    case "chest-pain":
      return buildLiveChestPainSnapshot(chart, asOf);
    case "elderly-fall":
      return buildLiveElderlyFallSnapshot(chart, asOf);
    case "obgyn":
      return buildLiveObgynSnapshot(chart, asOf);
    case "pediatrics":
      return buildLivePediatricsSnapshot(chart, asOf);
  }
}

function syntheticFor(specialty: SpecialtySnapshotId) {
  switch (specialty) {
    case "chest-pain":
      return buildSyntheticChestPainSnapshot();
    case "elderly-fall":
      return buildSyntheticElderlyFallSnapshot();
    case "obgyn":
      return buildSyntheticObgynSnapshot();
    case "pediatrics":
      return buildSyntheticPediatricsSnapshot();
  }
}

function counts(chart: LivePatientChart): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of chart.resources) out[r.resourceType] = (out[r.resourceType] ?? 0) + 1;
  return out;
}

/** Assemble the four specialty snapshots from already-loaded live charts, with synthetic fallback per specialty. */
export function assembleLiveSpecialtySuite(
  charts: LivePatientChart[],
  sources: LiveSourceStatus[],
  opts: { asOf?: string; patients?: Partial<Record<SpecialtySnapshotId, string>> } = {},
): LiveSpecialtySuite {
  const asOf = opts.asOf ?? new Date().toISOString();
  const anyLive = sources.some((s) => s.reachable);
  const build = <T,>(specialty: SpecialtySnapshotId): LoadedSnapshot<T> => {
    const requested = opts.patients?.[specialty];
    const chart = anyLive ? pickPatient(specialty, charts, asOf, requested) : null;
    if (chart) {
      return {
        specialty,
        snapshot: buildLiveSpecialtySnapshot(specialty, chart, asOf) as T,
        dataSource: originLabel(chart.origin),
        live: true,
        patient: { key: chart.patientKey, name: chart.displayName, sourceSystem: chart.sourceSystem },
        resourceCounts: counts(chart),
      };
    }
    return {
      specialty,
      snapshot: syntheticFor(specialty) as T,
      dataSource: SYNTHETIC_FALLBACK_LABEL,
      live: false,
      patient: null,
      resourceCounts: {},
      fallbackReason: !anyLive
        ? "No live FHIR source reachable"
        : requested
          ? "Requested patient not found in live sources"
          : "No matching live patient for this specialty",
    };
  };
  return {
    "chest-pain": build<ClinicalSnapshot>("chest-pain"),
    "elderly-fall": build<ElderlyFallSnapshot>("elderly-fall"),
    obgyn: build<ObgynSnapshot>("obgyn"),
    pediatrics: build<PediatricsSnapshot>("pediatrics"),
    sources,
    loadedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Source loaders
// ---------------------------------------------------------------------------

export type LiveLoaderOptions = {
  env?: Record<string, string | undefined>;
  asOf?: string;
  patients?: Partial<Record<SpecialtySnapshotId, string>>;
  timeoutMs?: number;
  /** Injectable fetch for tests. */
  fetchImpl?: typeof fetch;
};

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label + " timed out")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

export async function loadPostgresCharts(databaseUrl: string, timeoutMs = 4000): Promise<LivePatientChart[]> {
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: timeoutMs, statement_timeout: timeoutMs });
  await withTimeout(client.connect(), timeoutMs, "Postgres connect");
  try {
    const patients = await client.query<{
      id: string;
      source_system: string;
      display_name: string | null;
      birth_date: Date | null;
      gender: string | null;
    }>(
      "select id, source_system, display_name, birth_date, gender from patients where source_system not like 'upload-%' order by display_name",
    );
    const rows = await client.query<{
      patient_id: string;
      resource_type: string;
      fhir_id: string;
      resource: FhirJson;
      source_path: string | null;
      source_system: string | null;
    }>(
      "select patient_id, resource_type, fhir_id, resource, source_path, source_system from canonical_resources where duplicate_of_id is null and resource_type = any($1::text[])",
      [[...LIVE_RESOURCE_TYPES]],
    );
    const byPatient = new Map<string, LiveResource[]>();
    for (const r of rows.rows) {
      const list = byPatient.get(r.patient_id) ?? [];
      list.push({
        resourceType: r.resource_type,
        fhirId: r.fhir_id,
        resource: r.resource,
        sourcePath: r.source_path,
        sourceSystem: r.source_system,
        origin: "postgres",
      });
      byPatient.set(r.patient_id, list);
    }
    return patients.rows.map((p) => ({
      patientKey: p.id,
      sourceSystem: p.source_system,
      displayName: p.display_name ?? "Unknown",
      birthDate: p.birth_date ? new Date(p.birth_date).toISOString().slice(0, 10) : null,
      gender: p.gender,
      origin: "postgres" as const,
      resources: byPatient.get(p.id) ?? [],
    }));
  } finally {
    await client.end().catch(() => undefined);
  }
}

type ExternalConfig = { origin: "openemr" | "openmrs"; base: string; headers: Record<string, string> };

export function externalFhirConfigs(env: Record<string, string | undefined>): ExternalConfig[] {
  const out: ExternalConfig[] = [];
  const oemr = env.SNAPSHOT_OPENEMR_FHIR_URL ?? (env.TRANSFER_OPENEMR_URL ? env.TRANSFER_OPENEMR_URL.replace(/\/$/, "") + "/fhir" : "");
  if (oemr) {
    const headers: Record<string, string> = { Accept: "application/fhir+json" };
    if (env.SNAPSHOT_OPENEMR_FHIR_TOKEN) headers.Authorization = "Bearer " + env.SNAPSHOT_OPENEMR_FHIR_TOKEN;
    out.push({ origin: "openemr", base: oemr.replace(/\/$/, ""), headers });
  }
  const omrs = env.SNAPSHOT_OPENMRS_FHIR_URL ?? (env.TRANSFER_OPENMRS_URL ? env.TRANSFER_OPENMRS_URL.replace(/\/$/, "") + "/ws/fhir2/R4" : "");
  if (omrs) {
    const headers: Record<string, string> = { Accept: "application/fhir+json" };
    if (env.TRANSFER_OPENMRS_USERNAME && env.TRANSFER_OPENMRS_PASSWORD) {
      headers.Authorization = "Basic " + Buffer.from(env.TRANSFER_OPENMRS_USERNAME + ":" + env.TRANSFER_OPENMRS_PASSWORD).toString("base64");
    }
    out.push({ origin: "openmrs", base: omrs.replace(/\/$/, ""), headers });
  }
  return out;
}

async function fetchJson(url: string, headers: Record<string, string>, timeoutMs: number, fetchImpl: typeof fetch): Promise<FhirJson> {
  const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return (await res.json()) as FhirJson;
}

function bundleResources(b: FhirJson): FhirJson[] {
  return arr(b.entry).map((e) => rec(rec(e)?.resource)).filter((r): r is FhirJson => Boolean(r));
}

function patientName(p: FhirJson): string {
  const names = arr(p.name).map((n) => rec(n)).filter(Boolean) as FhirJson[];
  const n = names.find((x) => x.use === "official") ?? names[0];
  if (!n) return "Unknown";
  return [...arr(n.given).map(String), str(n.family) ?? ""].filter(Boolean).join(" ");
}

export async function loadExternalCharts(cfg: ExternalConfig, timeoutMs: number, fetchImpl: typeof fetch): Promise<LivePatientChart[]> {
  const patients = bundleResources(await fetchJson(cfg.base + "/Patient?_count=50", cfg.headers, timeoutMs, fetchImpl));
  const charts: LivePatientChart[] = [];
  for (const p of patients.slice(0, 50)) {
    const pid = str(p.id);
    if (!pid) continue;
    const resources: LiveResource[] = [
      { resourceType: "Patient", fhirId: pid, resource: p, sourcePath: "Patient/" + pid, sourceSystem: cfg.origin, origin: cfg.origin },
    ];
    await Promise.all(
      LIVE_RESOURCE_TYPES.filter((t) => t !== "Patient").map(async (type) => {
        const param = type === "AllergyIntolerance" || type === "Immunization" ? "patient" : "subject";
        try {
          const b = await fetchJson(cfg.base + "/" + type + "?" + param + "=" + encodeURIComponent(pid) + "&_count=200", cfg.headers, timeoutMs, fetchImpl);
          for (const r of bundleResources(b)) {
            if (r.resourceType !== type) continue;
            const id = str(r.id) ?? "unknown";
            resources.push({ resourceType: type, fhirId: id, resource: r, sourcePath: type + "/" + id, sourceSystem: cfg.origin, origin: cfg.origin });
          }
        } catch {
          // Resource type unsupported by this server; skip.
        }
      }),
    );
    charts.push({
      patientKey: cfg.origin + ":" + pid,
      sourceSystem: cfg.origin,
      displayName: patientName(p),
      birthDate: str(p.birthDate) ?? null,
      gender: str(p.gender) ?? null,
      origin: cfg.origin,
      resources,
    });
  }
  return charts;
}

/** Load live charts from every configured source; never throws — unreachable sources are reported in statuses. */
export async function loadLiveCharts(opts: LiveLoaderOptions = {}): Promise<{ charts: LivePatientChart[]; sources: LiveSourceStatus[] }> {
  const env = opts.env ?? process.env;
  const timeoutMs = opts.timeoutMs ?? 4000;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const charts: LivePatientChart[] = [];
  const sources: LiveSourceStatus[] = [];

  if (env.DATABASE_URL) {
    try {
      const pg = await loadPostgresCharts(env.DATABASE_URL, timeoutMs);
      charts.push(...pg);
      sources.push({ source: "postgres", configured: true, reachable: true, detail: LIVE_POSTGRES_LABEL, patients: pg.length });
    } catch (e) {
      sources.push({ source: "postgres", configured: true, reachable: false, detail: "Postgres unavailable: " + (e instanceof Error ? e.message : "error"), patients: 0 });
    }
  } else {
    sources.push({ source: "postgres", configured: false, reachable: false, detail: "DATABASE_URL not set", patients: 0 });
  }

  const externals = externalFhirConfigs(env);
  for (const origin of ["openemr", "openmrs"] as const) {
    const cfg = externals.find((c) => c.origin === origin);
    if (!cfg) {
      sources.push({ source: origin, configured: false, reachable: false, detail: "Not configured", patients: 0 });
      continue;
    }
    try {
      const ext = await loadExternalCharts(cfg, timeoutMs, fetchImpl);
      charts.push(...ext);
      sources.push({ source: origin, configured: true, reachable: true, detail: originLabel(origin) + " · " + cfg.base, patients: ext.length });
    } catch (e) {
      sources.push({ source: origin, configured: true, reachable: false, detail: "Unreachable: " + (e instanceof Error ? e.message : "error"), patients: 0 });
    }
  }
  return { charts, sources };
}

export async function loadLiveSpecialtySuite(opts: LiveLoaderOptions = {}): Promise<LiveSpecialtySuite> {
  const { charts, sources } = await loadLiveCharts(opts);
  return assembleLiveSpecialtySuite(charts, sources, { asOf: opts.asOf, patients: opts.patients });
}

// ---------------------------------------------------------------------------
// Sidebar Q&A over live snapshots
// ---------------------------------------------------------------------------

export function specialtyForRequest(snapshot?: SpecialtySnapshotId, action?: string): SpecialtySnapshotId | undefined {
  if (snapshot) return snapshot;
  if (action === "chest_pain_workup") return "chest-pain";
  if (action === "elderly_fall_workup") return "elderly-fall";
  if (action === "obgyn_summary") return "obgyn";
  if (action === "pediatric_summary") return "pediatrics";
  return undefined;
}

/**
 * Answer a specialty question from the live FHIR snapshot backend (provider-first layout).
 * Returns null when the request is not a specialty snapshot request.
 */
export async function resolveLiveSnapshotAnswer(params: {
  question: string;
  snapshot?: SpecialtySnapshotId;
  action?: string;
  patient?: string;
  env?: Record<string, string | undefined>;
}): Promise<(SnapshotAnswer & {
  dataSource: SnapshotDataSourceLabel;
  liveSnapshot: { specialty: SpecialtySnapshotId; patient: LoadedSnapshot<unknown>["patient"]; fallbackReason?: string };
  provider: { kind: "local-grounded"; label: string; model: string };
  generatedAt: string;
}) | null> {
  const specialty = specialtyForRequest(params.snapshot, params.action);
  if (!specialty) return null;
  const suite = await loadLiveSpecialtySuite({
    env: params.env,
    patients: params.patient ? { [specialty]: params.patient } : undefined,
  });
  const loaded = suite[specialty];
  const answer = answerSpecialtySnapshotQuestion(specialty, params.question, loaded.snapshot);
  return {
    ...answer,
    dataSource: loaded.dataSource,
    liveSnapshot: {
      specialty,
      patient: loaded.patient,
      ...(loaded.fallbackReason ? { fallbackReason: loaded.fallbackReason } : {}),
    },
    provider: {
      kind: "local-grounded",
      label: "Cross-EHR Snapshot · " + loaded.dataSource,
      model: loaded.live ? "live-fhir-r4-snapshot-v1" : "deterministic-fhir-ocr-snapshot-v1",
    },
    generatedAt: new Date().toISOString(),
  };
}
