import { abstentionAnswer, conceptTerms } from "./clinical-abstention";
import {
  withChestPainView,
  withElderlyFallView,
  withObgynView,
  withPediatricsView,
} from "./clinical-snapshot-view";
// EHR-agnostic chief-complaint clinical snapshot engine (FHIR R4 + OCR).
// Starts with the "chest-pain" ED workup; other complaints (e.g. shortness of breath, syncope)
// can be registered in CHIEF_COMPLAINT_WORKUPS without changing the extractors.
// Synthetic data only — never real PHI.

export type SourceEhr =
  | "Epic"
  | "Oracle Health (Cerner)"
  | "eClinicalWorks"
  | "Veradigm"
  | "OpenEMR"
  | "OpenMRS"
  | "Scanned Fax OCR"
  | "MediSync Postgres";

export const SOURCE_EHRS: readonly SourceEhr[] = [
  "Epic",
  "Oracle Health (Cerner)",
  "eClinicalWorks",
  "Veradigm",
  "OpenEMR",
  "OpenMRS",
  "Scanned Fax OCR",
  "MediSync Postgres",
];

export type ChiefComplaintId = "chest-pain";

export type SnapshotDomain =
  | "troponin"
  | "nt-probnp"
  | "echocardiogram"
  | "cardiac-cath"
  | "surgeries"
  | "blood-thinners";

export type SnapshotProvenance =
  | {
      kind: "fhir";
      sourceEhr: SourceEhr;
      resourceType: string;
      fhirId: string;
      sourcePath: string;
      snippet: string;
    }
  | {
      kind: "ocr";
      sourceEhr: SourceEhr;
      filename: string;
      page: number;
      lineStart: number;
      lineEnd: number;
      section: string;
      snippet: string;
      pageLines: string[];
    };

/** A verifiable source item; ids are namespaced "snap-" so the sidebar provenance viewer can resolve them. */
export type SnapshotEvidence = {
  id: string;
  citationLabel: string;
  sourceEhr: SourceEhr;
  sourceDetail?: string;
  provenance: SnapshotProvenance;
};

export type FlagLevel = "normal" | "high" | "low" | "abnormal";

export type LabReading = {
  value: number;
  unit: string;
  display: string;
  dateTime: string;
  flag: FlagLevel;
  referenceText?: string;
  evidence: SnapshotEvidence;
};

export type LabTile = {
  domain: "troponin" | "nt-probnp";
  title: string;
  loinc: string;
  latest: LabReading | null;
  previous: LabReading | null;
  deltaText: string | null;
  trend: "rising" | "falling" | "stable" | null;
  trendLabel: string | null;
  intervalText: string | null;
  assayLabel: string;
};

export type ReportFinding = { text: string; highlight?: boolean };

export type ReportTile = {
  domain: "echocardiogram" | "cardiac-cath";
  title: string;
  date: string | null;
  relativeText: string | null;
  headline: string;
  headlineSub?: string;
  findings: ReportFinding[];
  evidence: SnapshotEvidence[];
};

export type SurgeryEntry = {
  id: string;
  name: string;
  date: string;
  dateLabel: string;
  relativeText: string | null;
  cardiac: boolean;
  evidence: SnapshotEvidence;
};

export type BloodThinnerClass = "DOAC" | "VKA" | "heparin" | "P2Y12" | "aspirin" | "other";

export type BloodThinnerEntry = {
  id: string;
  name: string;
  sig: string;
  drugClass: BloodThinnerClass;
  classLabel: string;
  indication?: string;
  lastFilled?: string;
  lastFilledText?: string;
  warning?: string;
  evidence: SnapshotEvidence;
};

export type CompatibilityEntry = {
  sourceEhr: SourceEhr;
  access: string;
  resources: string[];
  status: "standard FHIR R4" | "FHIR R4 + OCR";
};

export type SnapshotPatient = {
  name: string;
  age: number;
  sex: "M" | "F";
  mrn: string;
  presentation: string;
  arrivedAt: string;
};

export type ClinicalSnapshot = {
  complaint: ChiefComplaintId;
  complaintLabel: string;
  patient: SnapshotPatient;
  troponin: LabTile;
  ntProbnp: LabTile;
  echocardiogram: ReportTile;
  cardiacCath: ReportTile;
  surgeries: SurgeryEntry[];
  bloodThinners: BloodThinnerEntry[];
  bloodThinnerSafety: { level: "critical" | "warning" | "info"; text: string } | null;
  sources: { sourceEhr: SourceEhr; details: string[]; domains: SnapshotDomain[] }[];
  compatibility: CompatibilityEntry[];
  evidence: SnapshotEvidence[];
};

// ---------------------------------------------------------------------------
// Workup definitions (extensible per chief complaint)
// ---------------------------------------------------------------------------

export type ChiefComplaintWorkup = {
  id: ChiefComplaintId;
  label: string;
  domains: { domain: SnapshotDomain; title: string }[];
  troponinLoinc: string[];
  ntProbnpLoinc: string[];
};

export const CHIEF_COMPLAINT_WORKUPS: Record<ChiefComplaintId, ChiefComplaintWorkup> = {
  "chest-pain": {
    id: "chest-pain",
    label: "Chest Pain (ED Workup)",
    domains: [
      { domain: "troponin", title: "Last Troponin" },
      { domain: "nt-probnp", title: "Last NT-proBNP" },
      { domain: "echocardiogram", title: "Last Echocardiogram" },
      { domain: "cardiac-cath", title: "Last Cardiac Catheterization" },
      { domain: "surgeries", title: "Prior Surgeries & Procedures" },
      { domain: "blood-thinners", title: "Active Blood Thinners" },
    ],
    // hs-Troponin I, hs-Troponin T, Troponin I, Troponin T
    troponinLoinc: ["89579-7", "67151-1", "10839-9", "6598-7", "48425-3", "76399-5"],
    // NT-proBNP (33762-6, 33763-4) and BNP (30934-4)
    ntProbnpLoinc: ["33762-6", "33763-4", "30934-4"],
  },
};

const FHIR_RESOURCES = ["Observation", "DiagnosticReport", "Procedure", "MedicationRequest"];

export const SNAPSHOT_COMPATIBILITY: CompatibilityEntry[] = [
  { sourceEhr: "Epic", access: "SMART on FHIR (Hyperspace sidebar)", resources: FHIR_RESOURCES, status: "standard FHIR R4" },
  { sourceEhr: "Oracle Health (Cerner)", access: "SMART on FHIR (PowerChart)", resources: FHIR_RESOURCES, status: "standard FHIR R4" },
  { sourceEhr: "eClinicalWorks", access: "SMART on FHIR app launch", resources: FHIR_RESOURCES, status: "standard FHIR R4" },
  { sourceEhr: "Veradigm", access: "SMART on FHIR / FHIR R4 API", resources: FHIR_RESOURCES, status: "standard FHIR R4" },
  { sourceEhr: "OpenEMR", access: "SMART on FHIR / FHIR R4 API", resources: FHIR_RESOURCES, status: "standard FHIR R4" },
  { sourceEhr: "OpenMRS", access: "FHIR2 module (R4)", resources: FHIR_RESOURCES, status: "standard FHIR R4" },
  {
    sourceEhr: "Scanned Fax OCR",
    access: "Outside-facility fax / PDF → OCR, page & line provenance",
    resources: ["DocumentReference (scanned)"],
    status: "FHIR R4 + OCR",
  },
];

// ---------------------------------------------------------------------------
// Input records
// ---------------------------------------------------------------------------

type FhirRecord = Record<string, unknown>;

export type FhirSourceRecord = {
  sourceEhr: SourceEhr;
  sourceDetail?: string;
  resource: FhirRecord;
};

export type OcrSourceRecord = {
  sourceEhr: SourceEhr;
  sourceDetail?: string;
  filename: string;
  text: string;
};

export type SnapshotInput = {
  complaint: ChiefComplaintId;
  patient: SnapshotPatient;
  asOf: string;
  fhir: FhirSourceRecord[];
  ocr: OcrSourceRecord[];
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function rec(v: unknown): FhirRecord | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as FhirRecord) : null;
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

export function conceptText(obj: unknown): string {
  const r = rec(obj);
  if (!r) return "";
  const parts: string[] = [];
  if (typeof r.text === "string") parts.push(r.text);
  for (const c of arr(r.coding)) {
    const d = str(rec(c)?.display);
    if (d) parts.push(d);
  }
  return parts.join(" | ");
}

export function conceptLoincCodes(obj: unknown): string[] {
  const r = rec(obj);
  if (!r) return [];
  return arr(r.coding)
    .map((c) => rec(c))
    .filter((c): c is FhirRecord => Boolean(c && c.system === "http://loinc.org"))
    .map((c) => String(c.code ?? ""));
}

function quantity(obj: unknown): { value: number; unit: string } | null {
  const q = rec(obj);
  if (!q || typeof q.value !== "number") return null;
  return { value: q.value, unit: str(q.unit) ?? str(q.code) ?? "" };
}

function formatNumber(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function prettyJson(resource: FhirRecord): string {
  const s = JSON.stringify(resource, null, 2);
  return s.length > 2400 ? s.slice(0, 2400) + "\n  // …truncated" : s;
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 86_400_000);
}

function monthsBetween(fromIso: string, toIso: string): number {
  const a = new Date(fromIso);
  const b = new Date(toIso);
  let m = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  if (b.getUTCDate() < a.getUTCDate()) m -= 1;
  return Math.max(0, m);
}

export function relativeText(fromIso: string, asOf: string): string {
  const days = daysBetween(fromIso, asOf);
  if (days <= 0) {
    const hours = Math.round((new Date(asOf).getTime() - new Date(fromIso).getTime()) / 3_600_000);
    return hours <= 0 ? "just now" : hours + " h ago";
  }
  if (days === 1) return "1 day ago";
  if (days < 60) return days + " days ago";
  const months = monthsBetween(fromIso, asOf);
  if (months < 24) return months + " months ago";
  return Math.floor(months / 12) + " years ago";
}

function intervalText(fromIso: string, toIso: string): string {
  const mins = Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 60_000);
  if (mins < 48 * 60) {
    const h = Math.round(mins / 60);
    return h + "h ago";
  }
  return relativeText(fromIso, toIso);
}

function slug(s: string): string {
  return s.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
}

function fhirEvidence(src: FhirSourceRecord, label: string, query: string): SnapshotEvidence {
  const type = String(src.resource.resourceType ?? "Resource");
  const id = String(src.resource.id ?? "unknown");
  return {
    id: "snap-" + type.toLowerCase() + "-" + slug(id),
    citationLabel: label + " · " + src.sourceEhr,
    sourceEhr: src.sourceEhr,
    sourceDetail: src.sourceDetail,
    provenance: {
      kind: "fhir",
      sourceEhr: src.sourceEhr,
      resourceType: type,
      fhirId: id,
      sourcePath: src.sourceEhr + (src.sourceDetail ? " " + src.sourceDetail : "") + " · " + query,
      snippet: prettyJson(src.resource),
    },
  };
}

// ---------------------------------------------------------------------------
// OCR parsing (outside-facility faxes) with page/line provenance
// ---------------------------------------------------------------------------

type OcrLine = {
  src: OcrSourceRecord;
  page: number;
  line: number;
  text: string;
  section: string;
  pageLines: string[];
};

function ocrLines(src: OcrSourceRecord): OcrLine[] {
  const pages = src.text.replace(/\r\n/g, "\n").split("\f");
  const out: OcrLine[] = [];
  pages.forEach((p, pi) => {
    const lines = p.split("\n");
    let section = "Document";
    lines.forEach((raw, li) => {
      const t = raw.trim();
      if (!t) return;
      const isHeading =
        li > 0 && !/^[-•*]/.test(t) && t === t.toUpperCase() && /[A-Z]{3}/.test(t) && t.length < 70;
      if (isHeading) {
        section = t.replace(/\s*\(.*\)\s*$/, "").trim();
        return;
      }
      out.push({ src, page: pi + 1, line: li + 1, text: t, section, pageLines: lines });
    });
  });
  return out;
}

function ocrEvidence(l: OcrLine, label: string): SnapshotEvidence {
  const start = Math.max(0, l.line - 2);
  const end = Math.min(l.pageLines.length, l.line + 1);
  return {
    id: "snap-ocr-" + slug(l.src.filename) + "-p" + l.page + "-l" + l.line,
    citationLabel: label + " · " + l.src.sourceEhr + " p." + l.page + " L" + l.line,
    sourceEhr: l.src.sourceEhr,
    sourceDetail: l.src.sourceDetail,
    provenance: {
      kind: "ocr",
      sourceEhr: l.src.sourceEhr,
      filename: l.src.filename,
      page: l.page,
      lineStart: l.line,
      lineEnd: l.line,
      section: l.section,
      snippet: l.pageLines
        .slice(start, end)
        .map((x, i) => "L" + (start + i + 1) + ": " + x)
        .join("\n"),
      pageLines: l.pageLines,
    },
  };
}

// ---------------------------------------------------------------------------
// Blood thinner catalog
// ---------------------------------------------------------------------------

type ThinnerDef = { re: RegExp; name: string; drugClass: BloodThinnerClass; classLabel: string };

const BLOOD_THINNERS: ThinnerDef[] = [
  { re: /\b(apixaban|eliquis)\b/i, name: "Apixaban (Eliquis)", drugClass: "DOAC", classLabel: "DOAC anticoagulant" },
  { re: /\b(rivaroxaban|xarelto)\b/i, name: "Rivaroxaban (Xarelto)", drugClass: "DOAC", classLabel: "DOAC anticoagulant" },
  { re: /\b(dabigatran|pradaxa)\b/i, name: "Dabigatran (Pradaxa)", drugClass: "DOAC", classLabel: "DOAC anticoagulant" },
  { re: /\b(edoxaban|savaysa)\b/i, name: "Edoxaban (Savaysa)", drugClass: "DOAC", classLabel: "DOAC anticoagulant" },
  { re: /\b(warfarin|coumadin|jantoven)\b/i, name: "Warfarin (Coumadin)", drugClass: "VKA", classLabel: "Vitamin K antagonist" },
  { re: /\b(enoxaparin|lovenox|heparin)\b/i, name: "Heparin / LMWH", drugClass: "heparin", classLabel: "Heparin anticoagulant" },
  { re: /\b(clopidogrel|plavix)\b/i, name: "Clopidogrel (Plavix)", drugClass: "P2Y12", classLabel: "P2Y12 antiplatelet" },
  { re: /\b(ticagrelor|brilinta)\b/i, name: "Ticagrelor (Brilinta)", drugClass: "P2Y12", classLabel: "P2Y12 antiplatelet" },
  { re: /\b(prasugrel|effient)\b/i, name: "Prasugrel (Effient)", drugClass: "P2Y12", classLabel: "P2Y12 antiplatelet" },
  { re: /\b(aspirin|acetylsalicylic)\b/i, name: "Aspirin", drugClass: "aspirin", classLabel: "Antiplatelet" },
];

function matchBloodThinner(text: string): ThinnerDef | null {
  return BLOOD_THINNERS.find((b) => b.re.test(text)) ?? null;
}

function doseAndSig(text: string): string {
  const m = text.match(/(\d+(?:\.\d+)?)\s*(mg|mcg)\b/i);
  const dose = m ? m[1] + " " + m[2]!.toLowerCase() : "";
  const freq = /\bBID\b|twice daily/i.test(text)
    ? "PO BID"
    : /\bTID\b|three times/i.test(text)
      ? "PO TID"
      : /\bdaily\b|\bQD\b|once daily|nightly/i.test(text)
        ? "PO daily"
        : "";
  return [dose, freq].filter(Boolean).join(" ");
}

// ---------------------------------------------------------------------------
// Lab extractors (Troponin, NT-proBNP)
// ---------------------------------------------------------------------------

function observationDate(r: FhirRecord): string {
  return str(r.effectiveDateTime) ?? str(rec(r.effectivePeriod)?.start) ?? str(r.issued) ?? "";
}

function interpretationFlag(r: FhirRecord): FlagLevel | null {
  for (const i of arr(r.interpretation)) {
    for (const c of arr(rec(i)?.coding)) {
      const code = str(rec(c)?.code)?.toUpperCase();
      if (code === "H" || code === "HH" || code === "HU") return "high";
      if (code === "L" || code === "LL") return "low";
      if (code === "A" || code === "AA") return "abnormal";
      if (code === "N") return "normal";
    }
  }
  return null;
}

function referenceRange(r: FhirRecord): { low?: number; high?: number; text?: string } {
  const rr = rec(arr(r.referenceRange)[0]);
  if (!rr) return {};
  return { low: quantity(rr.low)?.value, high: quantity(rr.high)?.value, text: str(rr.text) };
}

type ObsHit = {
  src: FhirSourceRecord;
  dateTime: string;
  value: number;
  unit: string;
  flag: FlagLevel;
  refText?: string;
};

function collectObservations(input: SnapshotInput, loincs: string[], textRe: RegExp): ObsHit[] {
  const hits: ObsHit[] = [];
  for (const src of input.fhir) {
    const r = src.resource;
    if (r.resourceType !== "Observation") continue;
    if (typeof r.status === "string" && /cancelled|entered-in-error/.test(r.status)) continue;
    const codes = conceptLoincCodes(r.code);
    const matches =
      codes.some((c) => loincs.includes(c)) || (codes.length === 0 && textRe.test(conceptText(r.code)));
    if (!matches) continue;
    const q = quantity(r.valueQuantity);
    if (!q) continue;
    const ref = referenceRange(r);
    let flag = interpretationFlag(r);
    if (!flag) {
      if (ref.high !== undefined && q.value > ref.high) flag = "high";
      else if (ref.low !== undefined && q.value < ref.low) flag = "low";
      else flag = "normal";
    }
    hits.push({
      src,
      dateTime: observationDate(r),
      value: q.value,
      unit: q.unit,
      flag,
      refText:
        ref.text ?? (ref.high !== undefined ? "< " + formatNumber(ref.high) + " " + q.unit : undefined),
    });
  }
  return hits.sort((a, b) => b.dateTime.localeCompare(a.dateTime));
}

function toReading(hit: ObsHit, label: string): LabReading {
  const loinc = conceptLoincCodes(hit.src.resource.code)[0];
  return {
    value: hit.value,
    unit: hit.unit,
    display: formatNumber(hit.value) + " " + hit.unit,
    dateTime: hit.dateTime,
    flag: hit.flag,
    referenceText: hit.refText,
    evidence: fhirEvidence(hit.src, label, "Observation?code=" + (loinc ?? "")),
  };
}

function buildLabTile(
  input: SnapshotInput,
  domain: "troponin" | "nt-probnp",
  title: string,
  loincs: string[],
  textRe: RegExp,
): LabTile {
  const hits = collectObservations(input, loincs, textRe);
  const short = title.replace(/^Last /, "");
  const latest = hits[0] ? toReading(hits[0], title) : null;
  const previous = hits[1] ? toReading(hits[1], "Previous " + short) : null;
  let deltaText: string | null = null;
  let trend: LabTile["trend"] = null;
  let trendLabel: string | null = null;
  let interval: string | null = null;
  if (latest && previous) {
    const d = latest.value - previous.value;
    const sign = d > 0 ? "+" : d < 0 ? "−" : "±";
    deltaText = "Δ " + sign + formatNumber(Math.abs(d)) + " " + latest.unit;
    trend = d > 0 ? "rising" : d < 0 ? "falling" : "stable";
    interval = intervalText(previous.dateTime, latest.dateTime);
    const pct = previous.value !== 0 ? Math.round((Math.abs(d) / previous.value) * 100) : 0;
    trendLabel =
      trend === "rising" ? "↑ Rising " + pct + "%" : trend === "falling" ? "↓ Falling " + pct + "%" : "→ Unchanged";
  }
  const codeText = hits[0] ? conceptText(hits[0].src.resource.code) : "";
  const assayLabel =
    domain === "troponin"
      ? /high sensitivity|hs-/i.test(codeText)
        ? /troponin t/i.test(codeText)
          ? "hs-Troponin T"
          : "hs-Troponin I"
        : "Troponin"
      : /30934-4/.test(hits[0] ? conceptLoincCodes(hits[0].src.resource.code).join(",") : "")
        ? "BNP"
        : "NT-proBNP";
  return {
    domain,
    title,
    loinc: hits[0] ? (conceptLoincCodes(hits[0].src.resource.code)[0] ?? loincs[0]!) : loincs[0]!,
    latest,
    previous,
    deltaText,
    trend,
    trendLabel,
    intervalText: interval,
    assayLabel,
  };
}

// ---------------------------------------------------------------------------
// Report extractors (Echocardiogram, Cardiac Catheterization)
// ---------------------------------------------------------------------------

function reportDate(r: FhirRecord): string {
  return str(r.effectiveDateTime) ?? str(rec(r.effectivePeriod)?.start) ?? str(r.issued) ?? "";
}

function splitFindings(conclusion: string): string[] {
  return conclusion
    .split(/\s*;\s*|\.\s+(?=[A-Z0-9])/)
    .map((s) => s.replace(/\.$/, "").trim())
    .filter(Boolean);
}

function latestReport(input: SnapshotInput, textRe: RegExp, loincs: string[]): FhirSourceRecord | null {
  const hits = input.fhir.filter((src) => {
    const r = src.resource;
    if (r.resourceType !== "DiagnosticReport") return false;
    const codes = conceptLoincCodes(r.code);
    return codes.some((c) => loincs.includes(c)) || textRe.test(conceptText(r.code));
  });
  hits.sort((a, b) => reportDate(b.resource).localeCompare(reportDate(a.resource)));
  return hits[0] ?? null;
}

function buildEchoTile(input: SnapshotInput): ReportTile {
  const hit = latestReport(input, /echocardiogra|\bTTE\b|\bTEE\b/i, ["34552-0", "42148-7", "59282-4"]);
  const base: ReportTile = {
    domain: "echocardiogram",
    title: "Last Echocardiogram",
    date: null,
    relativeText: null,
    headline: "No echocardiogram found",
    findings: [],
    evidence: [],
  };
  if (!hit) return base;
  const conclusion = str(hit.resource.conclusion) ?? "";
  const parts = splitFindings(conclusion);
  const ef = conclusion.match(/(?:LVEF|EF|ejection fraction)\s*[:=]?\s*(\d{1,2}(?:\.\d+)?)\s*%/i);
  const efNum = ef ? Number.parseFloat(ef[1]!) : null;
  const efWord = conclusion.match(
    /\((mildly reduced|moderately reduced|severely reduced|reduced|preserved|normal|hyperdynamic)\)/i,
  );
  const date = reportDate(hit.resource).slice(0, 10);
  return {
    ...base,
    date,
    relativeText: date ? relativeText(date, input.asOf) : null,
    headline: efNum !== null ? "LVEF " + efNum + "%" : "Echo report",
    headlineSub:
      efWord?.[1]?.toLowerCase() ?? (efNum !== null ? (efNum < 52 ? "reduced" : "preserved") : undefined),
    findings: parts
      .filter((p) => !/^(LVEF|EF|ejection fraction)/i.test(p))
      .map((p) => ({
        text: p,
        highlight:
          /hypokin|akines|dyskin|reduced|regurg|stenos|effusion|thrombus/i.test(p) && !/^no\b/i.test(p),
      })),
    evidence: [fhirEvidence(hit, "Echocardiogram report", "DiagnosticReport?category=cardiology")],
  };
}

function buildCathTile(input: SnapshotInput): ReportTile {
  const hit = latestReport(input, /catheteri[sz]ation|coronary angiogra/i, ["18745-0", "18752-6"]);
  const base: ReportTile = {
    domain: "cardiac-cath",
    title: "Last Cardiac Catheterization",
    date: null,
    relativeText: null,
    headline: "No cardiac catheterization found",
    findings: [],
    evidence: [],
  };
  if (!hit) return base;
  const conclusion = str(hit.resource.conclusion) ?? "";
  const parts = splitFindings(conclusion);
  const date = reportDate(hit.resource).slice(0, 10);
  const first = parts[0] ?? conclusion;
  const stent = /\bDES\b|stent/i.test(conclusion);
  return {
    ...base,
    date,
    relativeText: date ? relativeText(date, input.asOf) : null,
    headline: first.replace(/\s*→\s*/, " → "),
    headlineSub: stent ? "PCI with stent" : /non-obstructive|no significant/i.test(conclusion) ? "Non-obstructive" : undefined,
    findings: parts.slice(1).map((p) => ({
      text: p,
      highlight: /\d{2,3}\s*%/.test(p) && !/non-obstructive/i.test(p),
    })),
    evidence: [fhirEvidence(hit, "Cardiac catheterization report", "DiagnosticReport?category=cardiology")],
  };
}

// ---------------------------------------------------------------------------
// Procedures (Prior surgeries) — FHIR Procedure + OCR surgical history
// ---------------------------------------------------------------------------

const SURGERY_RE =
  /pci|stent|cabg|bypass|valve|pacemaker|icd|ablation|cholecystectomy|hernia|appendectomy|replacement|repair|surgery|-ectomy|-plasty|-otomy/i;

function procedureDate(r: FhirRecord): string {
  return (str(r.performedDateTime) ?? str(rec(r.performedPeriod)?.start) ?? "").slice(0, 10);
}

function buildSurgeries(input: SnapshotInput): SurgeryEntry[] {
  const out: SurgeryEntry[] = [];
  for (const src of input.fhir) {
    const r = src.resource;
    if (r.resourceType !== "Procedure") continue;
    if (typeof r.status === "string" && !/completed/.test(r.status)) continue;
    const name = conceptText(r.code).split(" | ")[0] ?? "";
    if (!name || !SURGERY_RE.test(name)) continue;
    const date = procedureDate(r);
    out.push({
      id: "surg-" + String(r.id ?? out.length),
      name,
      date,
      dateLabel: date,
      relativeText: date ? relativeText(date, input.asOf) : null,
      cardiac: /pci|stent|cabg|bypass|valve|pacemaker|icd|ablation|coronary|cardiac/i.test(name),
      evidence: fhirEvidence(src, "Procedure: " + name, "Procedure?patient="),
    });
  }
  for (const src of input.ocr) {
    for (const l of ocrLines(src)) {
      if (!/SURG|PROCEDURE|OPERATIVE/i.test(l.section)) continue;
      if (!/^[-•*]/.test(l.text)) continue;
      const clean = l.text.replace(/^[-•*]\s*/, "");
      if (!SURGERY_RE.test(clean)) continue;
      const year = clean.match(/\b(19|20)\d{2}(-\d{2}(-\d{2})?)?\b/)?.[0] ?? "";
      const name = clean.replace(/\s*\((?:19|20)\d{2}[^)]*\)\s*/, "").replace(/\s+—.*$/, "").trim();
      out.push({
        id: "surg-ocr-" + l.page + "-" + l.line,
        name,
        date: year,
        dateLabel: year,
        relativeText: null,
        cardiac: /pci|stent|cabg|bypass|valve|pacemaker|coronary|cardiac/i.test(name),
        evidence: ocrEvidence(l, "Surgical history: " + name),
      });
    }
  }
  // De-duplicate the same procedure reported by multiple sources (keep first / most structured)
  const seen = new Set<string>();
  const deduped = out.filter((s) => {
    const key = s.name.toLowerCase().replace(/[^a-z]/g, "").slice(0, 18) + "|" + s.date.slice(0, 4);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return deduped.sort((a, b) => b.date.localeCompare(a.date));
}

// ---------------------------------------------------------------------------
// Blood thinners — FHIR MedicationRequest (+ MedicationDispense last fill) + OCR meds
// ---------------------------------------------------------------------------

function medName(r: FhirRecord): string {
  return (
    conceptText(r.medicationCodeableConcept) ||
    str(rec(r.medicationReference)?.display) ||
    ""
  );
}

function buildBloodThinners(input: SnapshotInput): BloodThinnerEntry[] {
  const out: BloodThinnerEntry[] = [];
  const dispenses = input.fhir.filter((s) => s.resource.resourceType === "MedicationDispense");

  for (const src of input.fhir) {
    const r = src.resource;
    if (r.resourceType !== "MedicationRequest" && r.resourceType !== "MedicationStatement") continue;
    if (typeof r.status === "string" && r.status !== "active") continue;
    const title = medName(r);
    const def = matchBloodThinner(title);
    if (!def) continue;
    const dosage = str(rec(arr(r.dosageInstruction)[0])?.text) ?? str(rec(arr(r.dosage)[0])?.text) ?? "";
    const indication = conceptText(arr(r.reasonCode)[0]) || undefined;
    const disp = dispenses.find((d) => def.re.test(medName(d.resource)));
    const lastFilled = disp
      ? (str(disp.resource.whenHandedOver) ?? str(disp.resource.whenPrepared) ?? "").slice(0, 10)
      : undefined;
    const sig = doseAndSig(title + " " + dosage) || dosage;
    out.push({
      id: "bt-" + String(r.id ?? out.length),
      name: def.name,
      sig,
      drugClass: def.drugClass,
      classLabel: def.classLabel,
      indication: indication?.split(" | ")[0],
      lastFilled: lastFilled || undefined,
      lastFilledText: lastFilled ? "last filled " + relativeText(lastFilled, input.asOf) : undefined,
      warning:
        def.drugClass === "DOAC" || def.drugClass === "VKA"
          ? "Active " + def.drugClass + ": impacts urgent cath/procedure bleeding risk & reversal planning"
          : undefined,
      evidence: fhirEvidence(src, def.name, "MedicationRequest?status=active"),
    });
  }

  for (const src of input.ocr) {
    for (const l of ocrLines(src)) {
      if (!/MED/i.test(l.section)) continue;
      if (!/^[-•*]/.test(l.text)) continue;
      const clean = l.text.replace(/^[-•*]\s*/, "");
      if (/\b(stopped|discontinued|held)\b/i.test(clean)) continue;
      const def = matchBloodThinner(clean);
      if (!def) continue;
      if (out.some((e) => e.name === def.name)) continue;
      const indication = clean.match(/\((?:for\s+)?([^)]+)\)/i)?.[1];
      out.push({
        id: "bt-ocr-" + l.page + "-" + l.line,
        name: def.name,
        sig: doseAndSig(clean),
        drugClass: def.drugClass,
        classLabel: def.classLabel,
        indication,
        warning:
          def.drugClass === "DOAC" || def.drugClass === "VKA"
            ? "Active " + def.drugClass + ": impacts urgent cath/procedure bleeding risk & reversal planning"
            : undefined,
        evidence: ocrEvidence(l, def.name),
      });
    }
  }

  const order: BloodThinnerClass[] = ["DOAC", "VKA", "heparin", "P2Y12", "aspirin", "other"];
  return out.sort((a, b) => order.indexOf(a.drugClass) - order.indexOf(b.drugClass));
}

// ---------------------------------------------------------------------------
// Snapshot assembly
// ---------------------------------------------------------------------------

export function buildClinicalSnapshot(input: SnapshotInput): ClinicalSnapshot {
  const workup = CHIEF_COMPLAINT_WORKUPS[input.complaint];
  const troponin = buildLabTile(input, "troponin", "Last Troponin", workup.troponinLoinc, /troponin/i);
  const ntProbnp = buildLabTile(
    input,
    "nt-probnp",
    "Last NT-proBNP",
    workup.ntProbnpLoinc,
    /nt-?probnp|natriuretic peptide/i,
  );
  const echocardiogram = buildEchoTile(input);
  const cardiacCath = buildCathTile(input);
  const surgeries = buildSurgeries(input);
  const bloodThinners = buildBloodThinners(input);

  const domainEvidence: [SnapshotDomain, SnapshotEvidence[]][] = [
    ["troponin", [troponin.latest?.evidence, troponin.previous?.evidence].filter(Boolean) as SnapshotEvidence[]],
    ["nt-probnp", [ntProbnp.latest?.evidence, ntProbnp.previous?.evidence].filter(Boolean) as SnapshotEvidence[]],
    ["echocardiogram", echocardiogram.evidence],
    ["cardiac-cath", cardiacCath.evidence],
    ["surgeries", surgeries.map((s) => s.evidence)],
    ["blood-thinners", bloodThinners.map((b) => b.evidence)],
  ];

  const evidenceMap = new Map<string, SnapshotEvidence>();
  const sourceMap = new Map<SourceEhr, { details: Set<string>; domains: Set<SnapshotDomain> }>();
  for (const [domain, list] of domainEvidence) {
    for (const e of list) {
      if (!evidenceMap.has(e.id)) evidenceMap.set(e.id, e);
      const s = sourceMap.get(e.sourceEhr) ?? { details: new Set<string>(), domains: new Set<SnapshotDomain>() };
      if (e.sourceDetail) s.details.add(e.sourceDetail);
      s.domains.add(domain);
      sourceMap.set(e.sourceEhr, s);
    }
  }

  const anticoagulants = bloodThinners.filter((b) => ["DOAC", "VKA", "heparin"].includes(b.drugClass));
  const antiplatelets = bloodThinners.filter((b) => ["P2Y12", "aspirin"].includes(b.drugClass));
  let safety: ClinicalSnapshot["bloodThinnerSafety"] = null;
  if (bloodThinners.length > 0) {
    const combo =
      anticoagulants.length > 0 && antiplatelets.length > 0
        ? " Anticoagulant + antiplatelet combination further increases bleeding risk."
        : "";
    safety = {
      level: anticoagulants.length > 0 ? "critical" : "warning",
      text:
        "On " +
        bloodThinners.length +
        " blood thinner" +
        (bloodThinners.length === 1 ? "" : "s") +
        (anticoagulants.length > 0
          ? " including " + anticoagulants.map((a) => a.name + " (" + a.drugClass + ")").join(", ")
          : "") +
        " — review bleeding risk, reversal agents, and timing before urgent catheterization or procedures." +
        combo,
    };
  }

  return {
    complaint: input.complaint,
    complaintLabel: workup.label,
    patient: input.patient,
    troponin,
    ntProbnp,
    echocardiogram,
    cardiacCath,
    surgeries,
    bloodThinners,
    bloodThinnerSafety: safety,
    sources: SOURCE_EHRS.filter((s) => sourceMap.has(s)).map((s) => ({
      sourceEhr: s,
      details: [...sourceMap.get(s)!.details],
      domains: [...sourceMap.get(s)!.domains],
    })),
    compatibility: SNAPSHOT_COMPATIBILITY,
    evidence: [...evidenceMap.values()],
  };
}

// ---------------------------------------------------------------------------
// Synthetic multi-EHR chest pain ED presentation: Marcus542 Vance (64M)
// ---------------------------------------------------------------------------

export const CHEST_PAIN_AS_OF = "2026-12-20T09:40:00Z";

const LOINC = "http://loinc.org";

function labObs(opts: {
  id: string;
  loinc: string;
  display: string;
  text: string;
  value: number;
  unit: string;
  when: string;
  flag?: "H" | "L" | "N";
  refHigh?: number;
  refText?: string;
  performer: string;
}): FhirRecord {
  return {
    resourceType: "Observation",
    id: opts.id,
    status: "final",
    category: [
      {
        coding: [
          { system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory" },
        ],
      },
    ],
    code: { coding: [{ system: LOINC, code: opts.loinc, display: opts.display }], text: opts.text },
    subject: { reference: "Patient/marcus542-vance", display: "Marcus542 Vance" },
    effectiveDateTime: opts.when,
    valueQuantity: { value: opts.value, unit: opts.unit, system: "http://unitsofmeasure.org", code: opts.unit },
    ...(opts.flag
      ? {
          interpretation: [
            {
              coding: [
                {
                  system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
                  code: opts.flag,
                  display: opts.flag === "H" ? "High" : opts.flag === "L" ? "Low" : "Normal",
                },
              ],
            },
          ],
        }
      : {}),
    referenceRange: [
      {
        ...(opts.refHigh !== undefined ? { high: { value: opts.refHigh, unit: opts.unit } } : {}),
        ...(opts.refText ? { text: opts.refText } : {}),
      },
    ],
    performer: [{ display: opts.performer }],
  };
}

function medReq(opts: {
  id: string;
  text: string;
  rxnorm?: string;
  sig: string;
  reason: string;
  authoredOn: string;
}): FhirRecord {
  return {
    resourceType: "MedicationRequest",
    id: opts.id,
    status: "active",
    intent: "order",
    medicationCodeableConcept: {
      ...(opts.rxnorm
        ? { coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: opts.rxnorm, display: opts.text }] }
        : {}),
      text: opts.text,
    },
    subject: { reference: "Patient/marcus542-vance", display: "Marcus542 Vance" },
    authoredOn: opts.authoredOn,
    reasonCode: [{ text: opts.reason }],
    dosageInstruction: [{ text: opts.sig }],
  };
}

function proc(opts: { id: string; text: string; snomed?: string; when: string; note?: string }): FhirRecord {
  return {
    resourceType: "Procedure",
    id: opts.id,
    status: "completed",
    code: {
      ...(opts.snomed ? { coding: [{ system: "http://snomed.info/sct", code: opts.snomed, display: opts.text }] } : {}),
      text: opts.text,
    },
    subject: { reference: "Patient/marcus542-vance", display: "Marcus542 Vance" },
    performedDateTime: opts.when,
    ...(opts.note ? { note: [{ text: opts.note }] } : {}),
  };
}

export const CHEST_PAIN_CARDIOLOGY_FAX_FILENAME = "outside-cardiology-fax-lakeside-2026-12-12.pdf";

export const CHEST_PAIN_CARDIOLOGY_FAX_TEXT = [
  "LAKESIDE CARDIOLOGY ASSOCIATES — OUTPATIENT CARDIOLOGY FAX (SYNTHETIC)",
  "Patient: Marcus542 Vance   |   64M   |   Outside cardiology records",
  "Fax date: 2026-12-12   |   Cardiologist: Dr. Elena Ruiz, MD (Cardiology)",
  "",
  "ACTIVE MEDICATIONS (OUTPATIENT LIST)",
  "- Aspirin 81 mg PO daily (secondary prevention after RCA stent)",
  "- Atorvastatin 40 mg PO nightly",
  "- Metoprolol succinate 50 mg PO daily",
  "",
  "RECENT CLINIC NOTE",
  "- Paroxysmal atrial fibrillation; on oral anticoagulation per Epic medication list.",
  "- Reports intermittent exertional chest tightness over the past 2 weeks.",
  "",
  "SURGICAL HISTORY (OUTSIDE RECORDS)",
  "- PCI with DES to proximal RCA (2025)",
].join("\n");

export function buildSyntheticChestPainInput(): SnapshotInput {
  const cerner = "Oracle Health (Cerner)" as const;
  const fhir: FhirSourceRecord[] = [
    // Cerner ED labs — troponin series
    {
      sourceEhr: cerner,
      sourceDetail: "ED Lab",
      resource: labObs({
        id: "cerner-hstni-2026122009",
        loinc: "89579-7",
        display: "Troponin I.cardiac [Mass/volume] in Serum or Plasma by High sensitivity method",
        text: "hs-Troponin I",
        value: 42,
        unit: "ng/L",
        when: "2026-12-20T09:40:00Z",
        flag: "H",
        refHigh: 34,
        refText: "≤ 34 ng/L (99th percentile, male)",
        performer: "Oracle Health (Cerner) ED Laboratory",
      }),
    },
    {
      sourceEhr: cerner,
      sourceDetail: "ED Lab",
      resource: labObs({
        id: "cerner-hstni-2026122007",
        loinc: "89579-7",
        display: "Troponin I.cardiac [Mass/volume] in Serum or Plasma by High sensitivity method",
        text: "hs-Troponin I",
        value: 18,
        unit: "ng/L",
        when: "2026-12-20T07:40:00Z",
        flag: "N",
        refHigh: 34,
        refText: "≤ 34 ng/L (99th percentile, male)",
        performer: "Oracle Health (Cerner) ED Laboratory",
      }),
    },
    // Cerner ED labs — NT-proBNP
    {
      sourceEhr: cerner,
      sourceDetail: "ED Lab",
      resource: labObs({
        id: "cerner-ntprobnp-2026122009",
        loinc: "33762-6",
        display: "Natriuretic peptide.B prohormone N-Terminal [Mass/volume] in Serum or Plasma",
        text: "NT-proBNP",
        value: 1480,
        unit: "pg/mL",
        when: "2026-12-20T09:40:00Z",
        flag: "H",
        refHigh: 125,
        refText: "< 125 pg/mL",
        performer: "Oracle Health (Cerner) ED Laboratory",
      }),
    },
    {
      sourceEhr: cerner,
      sourceDetail: "ED Lab",
      resource: labObs({
        id: "cerner-ntprobnp-20260618",
        loinc: "33762-6",
        display: "Natriuretic peptide.B prohormone N-Terminal [Mass/volume] in Serum or Plasma",
        text: "NT-proBNP",
        value: 620,
        unit: "pg/mL",
        when: "2026-06-18T14:05:00Z",
        flag: "H",
        refHigh: 125,
        refText: "< 125 pg/mL",
        performer: "Oracle Health (Cerner) Laboratory",
      }),
    },
    // Epic Cardiology — echocardiogram
    {
      sourceEhr: "Epic",
      sourceDetail: "Cardiology",
      resource: {
        resourceType: "DiagnosticReport",
        id: "epic-echo-20260618",
        status: "final",
        category: [{ coding: [{ system: LOINC, code: "LP29708-2", display: "Cardiology" }], text: "Cardiology" }],
        code: {
          coding: [{ system: LOINC, code: "34552-0", display: "2D echocardiogram panel" }],
          text: "Transthoracic echocardiogram (TTE)",
        },
        subject: { reference: "Patient/marcus542-vance", display: "Marcus542 Vance" },
        effectiveDateTime: "2026-06-18T10:30:00Z",
        issued: "2026-06-18T15:12:00Z",
        performer: [{ display: "Epic Cardiology — Echo Lab" }],
        conclusion:
          "LVEF 45% (mildly reduced). Inferior wall hypokinesis. Mild mitral regurgitation. No pericardial effusion.",
      },
    },
    // Epic Cath Lab — cardiac catheterization
    {
      sourceEhr: "Epic",
      sourceDetail: "Cath Lab",
      resource: {
        resourceType: "DiagnosticReport",
        id: "epic-cath-20251020",
        status: "final",
        category: [{ coding: [{ system: LOINC, code: "LP29708-2", display: "Cardiology" }], text: "Cardiology" }],
        code: {
          coding: [{ system: LOINC, code: "18745-0", display: "Cardiac catheterization study" }],
          text: "Left heart catheterization with coronary angiography",
        },
        subject: { reference: "Patient/marcus542-vance", display: "Marcus542 Vance" },
        effectiveDateTime: "2025-10-20T13:15:00Z",
        issued: "2025-10-20T17:40:00Z",
        performer: [{ display: "Epic Cath Lab" }],
        conclusion:
          "85% proximal RCA stenosis → DES placed. 40% mid-LAD non-obstructive plaque. Preserved TIMI-3 flow.",
      },
    },
    // Procedures — Epic + eClinicalWorks
    {
      sourceEhr: "Epic",
      sourceDetail: "Cath Lab",
      resource: proc({
        id: "epic-proc-pci-rca-20251020",
        text: "PCI with DES to proximal RCA",
        snomed: "415070008",
        when: "2025-10-20",
        note: "Drug-eluting stent placed to 85% proximal RCA lesion; TIMI-3 flow restored.",
      }),
    },
    {
      sourceEhr: "eClinicalWorks",
      sourceDetail: "Surgical History",
      resource: proc({
        id: "ecw-proc-lap-chole-2019",
        text: "Laparoscopic cholecystectomy",
        snomed: "45595009",
        when: "2019-04-11",
      }),
    },
    {
      sourceEhr: "eClinicalWorks",
      sourceDetail: "Surgical History",
      resource: proc({
        id: "ecw-proc-hernia-2014",
        text: "Right inguinal hernia repair",
        snomed: "44558001",
        when: "2014-09-03",
      }),
    },
    // Epic medications — blood thinners
    {
      sourceEhr: "Epic",
      sourceDetail: "Medication List",
      resource: medReq({
        id: "epic-medreq-apixaban",
        text: "Apixaban (Eliquis) 5 mg oral tablet",
        rxnorm: "1364445",
        sig: "Take 1 tablet (5 mg) by mouth twice daily (BID)",
        reason: "Paroxysmal atrial fibrillation",
        authoredOn: "2026-09-02",
      }),
    },
    {
      sourceEhr: "Epic",
      sourceDetail: "Pharmacy",
      resource: {
        resourceType: "MedicationDispense",
        id: "epic-meddisp-apixaban-20261208",
        status: "completed",
        medicationCodeableConcept: { text: "Apixaban (Eliquis) 5 mg oral tablet" },
        subject: { reference: "Patient/marcus542-vance", display: "Marcus542 Vance" },
        whenHandedOver: "2026-12-08T16:20:00Z",
        daysSupply: { value: 30, unit: "days" },
      },
    },
    {
      sourceEhr: "Epic",
      sourceDetail: "Medication List",
      resource: medReq({
        id: "epic-medreq-clopidogrel",
        text: "Clopidogrel (Plavix) 75 mg oral tablet",
        rxnorm: "309362",
        sig: "Take 1 tablet (75 mg) by mouth daily",
        reason: "Post-RCA stent (dual antiplatelet therapy)",
        authoredOn: "2025-10-21",
      }),
    },
    {
      sourceEhr: "Epic",
      sourceDetail: "Medication List",
      resource: medReq({
        id: "epic-medreq-atorvastatin",
        text: "Atorvastatin 40 mg oral tablet",
        sig: "Take 1 tablet by mouth nightly",
        reason: "Coronary artery disease",
        authoredOn: "2025-10-21",
      }),
    },
  ];

  return {
    complaint: "chest-pain",
    patient: {
      name: "Marcus542 Vance",
      age: 64,
      sex: "M",
      mrn: "MV-542-ED",
      presentation: "Substernal chest pain, ED presentation",
      arrivedAt: "2026-12-20T07:15:00Z",
    },
    asOf: CHEST_PAIN_AS_OF,
    fhir,
    ocr: [
      {
        sourceEhr: "Scanned Fax OCR",
        sourceDetail: "Outpatient Cardiology",
        filename: CHEST_PAIN_CARDIOLOGY_FAX_FILENAME,
        text: CHEST_PAIN_CARDIOLOGY_FAX_TEXT,
      },
    ],
  };
}

export function buildSyntheticChestPainSnapshot(): ClinicalSnapshot {
  return buildClinicalSnapshot(buildSyntheticChestPainInput());
}

// ---------------------------------------------------------------------------
// Grounded sidebar answers across the 6 chest-pain domains
// ---------------------------------------------------------------------------

export type SnapshotAnswer = {
  answer: string;
  bullets: { text: string; citations: { itemId: string; label: string }[] }[];
  citations: { itemId: string; label: string }[];
  /** Provider-first structured layout (headline, compact rows, short citation pills). */
  view?: import("./clinical-suggested").ProviderAnswerView;
  /** Where the snapshot behind this answer came from (live loader only). */
  dataSource?: string;
};

const cite = (e: SnapshotEvidence | undefined) => (e ? [{ itemId: e.id, label: e.citationLabel }] : []);

function flagWord(f: FlagLevel): string {
  return f === "high" ? "↑ HIGH" : f === "low" ? "↓ LOW" : f === "abnormal" ? "ABNORMAL" : "normal";
}

function labBullet(t: LabTile): { text: string; citations: { itemId: string; label: string }[] } {
  if (!t.latest) return { text: t.title + ": no result found across connected sources.", citations: [] };
  const src = t.latest.evidence.sourceEhr + (t.latest.evidence.sourceDetail ? " " + t.latest.evidence.sourceDetail : "");
  let text =
    t.title +
    ": " +
    t.assayLabel +
    " " +
    t.latest.display +
    " (" +
    flagWord(t.latest.flag) +
    (t.latest.referenceText ? ", ref " + t.latest.referenceText : "") +
    ")";
  if (t.previous) {
    text +=
      "; previous " +
      t.previous.display +
      " " +
      (t.intervalText ?? "") +
      (t.deltaText ? ", " + t.deltaText : "");
  }
  text += " — source: " + src + ".";
  return {
    text,
    citations: [...cite(t.latest.evidence), ...cite(t.previous?.evidence)],
  };
}

function reportBullet(t: ReportTile): { text: string; citations: { itemId: string; label: string }[] } {
  const ev = t.evidence[0];
  const when = [t.date, t.relativeText].filter(Boolean).join(", ");
  const src = ev ? ev.sourceEhr + (ev.sourceDetail ? " " + ev.sourceDetail : "") : "unknown";
  const text =
    t.title +
    (when ? " (" + when + ")" : "") +
    ": " +
    [t.headline + (t.headlineSub ? " (" + t.headlineSub + ")" : ""), ...t.findings.map((f) => f.text)].join("; ") +
    " — source: " +
    src +
    ".";
  return { text, citations: cite(ev) };
}

function surgeryBullet(s: ClinicalSnapshot): { text: string; citations: { itemId: string; label: string }[] } {
  if (s.surgeries.length === 0) return { text: "Prior Surgeries & Procedures: none found.", citations: [] };
  return {
    text:
      "Prior Surgeries & Procedures: " +
      s.surgeries
        .map(
          (x) =>
            x.name +
            " (" +
            (x.relativeText && /month/.test(x.relativeText) ? x.relativeText : x.date.slice(0, 4)) +
            ", " +
            x.evidence.sourceEhr +
            ")",
        )
        .join("; ") +
      ".",
    citations: s.surgeries.flatMap((x) => cite(x.evidence)),
  };
}

function thinnerBullets(s: ClinicalSnapshot): { text: string; citations: { itemId: string; label: string }[] }[] {
  const out = s.bloodThinners.map((b) => ({
    text:
      b.name +
      " " +
      b.sig +
      (b.indication ? " — " + b.indication : "") +
      (b.lastFilledText ? "; " + b.lastFilledText : "") +
      (b.warning ? ". ⚠️ " + b.warning : "") +
      " — source: " +
      b.evidence.sourceEhr +
      (b.evidence.sourceDetail ? " (" + b.evidence.sourceDetail + ")" : "") +
      ".",
    citations: cite(b.evidence),
  }));
  if (s.bloodThinnerSafety) {
    out.push({
      text: "Safety: " + s.bloodThinnerSafety.text,
      citations: s.bloodThinners.flatMap((b) => cite(b.evidence)),
    });
  }
  return out;
}

function dedupe(cs: { itemId: string; label: string }[]) {
  const seen = new Set<string>();
  return cs.filter((c) => (seen.has(c.itemId) ? false : (seen.add(c.itemId), true)));
}

function fullWorkupBullets(s: ClinicalSnapshot): SnapshotAnswer["bullets"] {
  return [
    labBullet(s.troponin),
    labBullet(s.ntProbnp),
    reportBullet(s.echocardiogram),
    reportBullet(s.cardiacCath),
    surgeryBullet(s),
    ...thinnerBullets(s),
  ];
}

function fullWorkupAnswer(s: ClinicalSnapshot, who: string): string {
  return (
    "Chest Pain Instant Workup for " +
    who +
    " — 6 domains pulled across " +
    s.sources.map((x) => x.sourceEhr).join(", ") +
    ":"
  );
}

/**
 * Deterministic, fully cited answers for chest-pain workup questions in the clinical AI sidebar.
 */
export function answerChestPainSnapshotQuestion(question: string, s: ClinicalSnapshot): SnapshotAnswer {
  const q = question.toLowerCase();
  const who = s.patient.name + " (" + s.patient.age + s.patient.sex + ", " + s.patient.presentation.replace(/^Substernal/, "substernal") + ")";
  let bullets: SnapshotAnswer["bullets"] = [];
  let answer = "";

  const asksThinners = /(blood thinner|anticoag|antiplatelet|apixaban|eliquis|clopidogrel|plavix|aspirin|doac|bleed|reversal|before cath)/.test(q);
  const asksTrop = /troponin/.test(q);
  const asksNtp = /(nt-?pro|bnp|natriuretic)/.test(q);
  const asksEcho = /(echo|lvef|ejection|ventric)/.test(q);
  const asksCath = /(cath|angiogra|stent|rca|lad)/.test(q);
  const asksSurg = /(surg|procedure|operative|cholecyst|hernia|pci)/.test(q);

  const asksFullWorkup = /(chest pain workup|workup|snapshot|overview|summar)/.test(q);
  const asksRecentProcs = /(last|recent|past)\s*(6|six)\s*months/.test(q);
  const asksMedChanges = /(med(ication)?s?\s*change|changes?\s*(to|in)\s*(the\s*)?(meds|medications)|recent med)/.test(q);

  if (asksRecentProcs) {
    const since = "2026-06-23";
    const procs = s.surgeries.filter((x) => x.date >= since && x.date <= "2026-12-23");
    const bullets: SnapshotAnswer["bullets"] = procs.map((x) => ({
      text: x.date.slice(0, 10) + " — " + x.name + " — source: " + x.evidence.sourceEhr,
      citations: cite(x.evidence),
    }));
    if (s.cardiacCath.date && s.cardiacCath.date >= since && !procs.some((x) => /cath/i.test(x.name))) {
      bullets.push(reportBullet(s.cardiacCath));
    }
    if (bullets.length === 0) {
      const b = surgeryBullet(s);
      bullets.push({ text: "No procedures dated " + since + " or later. " + b.text, citations: b.citations });
    }
    return {
      answer: "Procedures in the last 6 months (since " + since + ") for " + who + ":",
      bullets,
      citations: dedupe(bullets.flatMap((b) => b.citations)),
    };
  }

  if (asksMedChanges) {
    const bullets = thinnerBullets(s);
    return {
      answer: "Recent medication changes for " + who + " (blood thinners and cardiac meds on the reconciled list):",
      bullets: bullets.length ? bullets : [{ text: "No recent medication changes documented.", citations: [] }],
      citations: dedupe(bullets.flatMap((b) => b.citations)),
    };
  }

  if (asksFullWorkup) {
    bullets = fullWorkupBullets(s);
    answer = fullWorkupAnswer(s, who);
  } else if (asksThinners && !asksTrop && !asksEcho) {
    bullets = thinnerBullets(s);
    answer =
      s.bloodThinners.length > 0
        ? "Yes — " +
          who +
          " is on " +
          s.bloodThinners.map((b) => b.name + " " + b.sig).join(", ") +
          ". Review bleeding risk and reversal planning before catheterization."
        : "No active anticoagulants or antiplatelets were found for " + who + ".";
  } else if ((asksTrop || asksNtp || asksEcho) && (asksTrop ? 1 : 0) + (asksNtp ? 1 : 0) + (asksEcho ? 1 : 0) + (asksCath ? 1 : 0) >= 2) {
    if (asksTrop) bullets.push(labBullet(s.troponin));
    if (asksNtp) bullets.push(labBullet(s.ntProbnp));
    if (asksEcho) bullets.push(reportBullet(s.echocardiogram));
    if (asksCath) bullets.push(reportBullet(s.cardiacCath));
    answer = "Comparison across the requested chest-pain domains for " + who + ":";
  } else if (asksTrop) {
    bullets = [labBullet(s.troponin)];
    answer = "Latest troponin trend for " + who + ":";
  } else if (asksNtp) {
    bullets = [labBullet(s.ntProbnp)];
    answer = "Latest NT-proBNP for " + who + ":";
  } else if (asksEcho) {
    bullets = [reportBullet(s.echocardiogram)];
    answer = "Most recent echocardiogram for " + who + ":";
  } else if (asksCath && !asksSurg) {
    bullets = [reportBullet(s.cardiacCath)];
    answer = "Most recent cardiac catheterization for " + who + ":";
  } else if (asksSurg) {
    bullets = [surgeryBullet(s)];
    answer = "Prior surgeries and cardiac procedures for " + who + ":";
  } else if (asksOverviewFallback(q)) {
    bullets = fullWorkupBullets(s);
    answer = fullWorkupAnswer(s, who);
  } else {
    // Specific lab/imaging/procedure outside the chest-pain domains: abstain rather than dump the snapshot.
    const a = abstentionAnswer(question, [], {
      availableNote: "troponin, NT-proBNP, echo, cath, surgeries/procedures, blood thinners (chest-pain snapshot domains)",
    });
    return { answer: a.answer, bullets: a.bullets, citations: [] };
  }

  return { answer, bullets, citations: dedupe(bullets.flatMap((b) => b.citations)) };
}

// ---------------------------------------------------------------------------
// Multi-Specialty Snapshot Suite (Chest Pain + Elderly Fall + OB/GYN + Pediatrics)
// ---------------------------------------------------------------------------

import {
  answerElderlyFallQuestion,
  answerObgynQuestion,
  answerPediatricsQuestion,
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
  type StiResultEntry,
  type TherapyNoteEntry,
} from "./clinical-specialties";

export {
  answerElderlyFallQuestion,
  answerObgynQuestion,
  answerPediatricsQuestion,
  buildSyntheticElderlyFallSnapshot,
  buildSyntheticObgynSnapshot,
  buildSyntheticPediatricsSnapshot,
};

export type {
  BeersMedicationEntry,
  ElderlyFallSnapshot,
  ImmunizationPill,
  JointSurgeryEntry,
  ObgynSnapshot,
  PediatricXrayEntry,
  PediatricsSnapshot,
  StiResultEntry,
  TherapyNoteEntry,
};

export type SpecialtySnapshotId = "chest-pain" | "elderly-fall" | "obgyn" | "pediatrics";

export type SpecialtySnapshotSuite = {
  "chest-pain": ClinicalSnapshot;
  "elderly-fall": ElderlyFallSnapshot;
  obgyn: ObgynSnapshot;
  pediatrics: PediatricsSnapshot;
};

export function buildAllSpecialtySnapshots(): SpecialtySnapshotSuite {
  return {
    "chest-pain": buildSyntheticChestPainSnapshot(),
    "elderly-fall": buildSyntheticElderlyFallSnapshot(),
    obgyn: buildSyntheticObgynSnapshot(),
    pediatrics: buildSyntheticPediatricsSnapshot(),
  };
}

export type SpecialtySnapshotFor<S extends SpecialtySnapshotId> = SpecialtySnapshotSuite[S];

/**
 * Answer a specialty snapshot question in the provider-first layout.
 * `snapshot` lets callers pass a live FHIR snapshot; omitted = built-in synthetic chart.
 */
export function answerSpecialtySnapshotQuestion(
  specialty: SpecialtySnapshotId,
  question: string,
  snapshot?: SpecialtySnapshotSuite[SpecialtySnapshotId],
): SnapshotAnswer {
  switch (specialty) {
    case "chest-pain": {
      const s = (snapshot as ClinicalSnapshot | undefined) ?? buildSyntheticChestPainSnapshot();
      return withChestPainView(question, s, answerChestPainSnapshotQuestion(question, s));
    }
    case "elderly-fall": {
      const s = (snapshot as ElderlyFallSnapshot | undefined) ?? buildSyntheticElderlyFallSnapshot();
      return withElderlyFallView(question, s, answerElderlyFallQuestion(question, s));
    }
    case "obgyn": {
      const s = (snapshot as ObgynSnapshot | undefined) ?? buildSyntheticObgynSnapshot();
      return withObgynView(question, s, answerObgynQuestion(question, s));
    }
    case "pediatrics": {
      const s = (snapshot as PediatricsSnapshot | undefined) ?? buildSyntheticPediatricsSnapshot();
      return withPediatricsView(question, s, answerPediatricsQuestion(question, s));
    }
  }
}

/** Generic chart questions (no specific clinical concept) still get the full snapshot overview. */
function asksOverviewFallback(q: string): boolean {
  if (/\b(summar|overview|snapshot|workup|review|everything|full|all)\b/.test(q)) return true;
  return conceptTerms(q).length === 0;
}
