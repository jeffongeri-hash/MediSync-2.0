// FHIR / OCR adapter for the deterministic safety panel (Claude's Dec 25 chart-search modules).
// Converts a patient's FHIR resources (Postgres canonical_resources or synthetic snapshot records),
// clinical notes (DocumentReference) and scanned OCR documents into the ChartDoc format that
// safety-panel.ts expects, and reads today's chief complaint from Encounter.reasonCode.
// Pure functions, no AI, no network. Synthetic data only.
import type { ChartDoc, PatientIdentity, Section } from "./chart-search";
import { safetyPanel, type SafetyPanel } from "./safety-panel";

type Json = Record<string, unknown>;
const rec = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** CodeableConcept text, else the first coding display. */
export function conceptText(v: unknown): string | undefined {
  const r = rec(v);
  if (!r) return undefined;
  const text = str(r.text);
  if (text) return text;
  for (const c of arr(r.coding)) {
    const d = str(rec(c)?.display);
    if (d) return d;
  }
  return undefined;
}

export type FhirRow = { resourceType: string; fhirId: string; resource: unknown; mapped?: unknown };

// ---------------------------------------------------------------- encounters

export type EncounterLike = {
  resourceType?: string;
  id?: string;
  status?: string;
  period?: { start?: string; end?: string };
  reasonCode?: unknown;
  type?: unknown;
};

export type ChiefComplaint = {
  text: string;
  encounterId: string | null;
  encounterDate: string | null;
  encounterStatus: string | null;
  /** Which encounter supplied it. */
  basis: "active" | "today" | "latest";
  field: "reasonCode.text" | "reasonCode.coding.display";
};

const ACTIVE = new Set(["in-progress", "arrived", "triaged", "onleave"]);
const IGNORED = new Set(["entered-in-error", "cancelled"]);

function startOf(e: EncounterLike): string {
  return str(e.period?.start) ?? "";
}

function reasonOf(e: EncounterLike): { text: string; field: ChiefComplaint["field"] } | null {
  const reasons = arr(e.reasonCode);
  const texts: string[] = [];
  let field: ChiefComplaint["field"] | null = null;
  for (const rc of reasons) {
    const r = rec(rc);
    if (!r) continue;
    const t = str(r.text);
    if (t) {
      texts.push(t);
      field ??= "reasonCode.text";
      continue;
    }
    for (const c of arr(r.coding)) {
      const d = str(rec(c)?.display);
      if (d) {
        texts.push(d);
        field ??= "reasonCode.coding.display";
        break;
      }
    }
  }
  const text = [...new Set(texts)].join("; ");
  return text && field ? { text, field } : null;
}

/**
 * Today's chief complaint from FHIR Encounter.reasonCode.
 * Order: an active encounter (in-progress / arrived / triaged / onleave), else an encounter that
 * started on `today`, else the latest encounter by period.start. The chosen encounter is used even
 * when it has no reasonCode (returns null) — an older visit's reason is never passed off as today's.
 */
/** The encounter that counts as today's: active, else one starting today, else the latest. */
export function chosenEncounter<T extends EncounterLike>(encounters: readonly T[], today: string): { encounter: T; basis: ChiefComplaint["basis"] } | null {
  const list = encounters.filter((e) => e && typeof e === "object" && !IGNORED.has(e.status ?? ""));
  if (list.length === 0) return null;
  const newest = (xs: T[]) => [...xs].sort((a, b) => startOf(b).localeCompare(startOf(a)))[0];
  const active = newest(list.filter((e) => ACTIVE.has(e.status ?? "")));
  if (active) return { encounter: active, basis: "active" };
  const todays = newest(list.filter((e) => startOf(e).slice(0, 10) === today));
  if (todays) return { encounter: todays, basis: "today" };
  const latest = newest(list);
  return latest ? { encounter: latest, basis: "latest" } : null;
}

export function chiefComplaintFromEncounters(
  encounters: readonly EncounterLike[],
  today: string,
): ChiefComplaint | null {
  const list = encounters.filter((e) => e && typeof e === "object" && !IGNORED.has(e.status ?? ""));
  if (list.length === 0) return null;
  const newest = (xs: EncounterLike[]) => [...xs].sort((a, b) => startOf(b).localeCompare(startOf(a)))[0];
  const active = newest(list.filter((e) => ACTIVE.has(e.status ?? "")));
  const todays = newest(list.filter((e) => startOf(e).slice(0, 10) === today));
  const chosen = active ?? todays ?? newest(list);
  if (!chosen) return null;
  const reason = reasonOf(chosen);
  if (!reason) return null;
  return {
    text: reason.text,
    encounterId: str(chosen.id) ?? null,
    encounterDate: startOf(chosen).slice(0, 10) || null,
    encounterStatus: str(chosen.status) ?? null,
    basis: active ? "active" : todays ? "today" : "latest",
    field: reason.field,
  };
}

// ---------------------------------------------------------------- chart docs

const HEADINGS: [RegExp, string][] = [
  [/^chief complaint|^cc$|^presenting complaint|^reason for visit/i, "CHIEF_COMPLAINT"],
  [/allerg/i, "ALLERGIES"],
  [/discontinued|stopped med/i, "DISCONTINUED_MEDICATIONS"],
  [/medication|^meds\b|discharge med|home med/i, "MEDICATIONS"],
  [/code status|resuscitation|advance directive|goals of care/i, "CODE_STATUS"],
];

function sectionName(heading: string): string {
  for (const [rx, name] of HEADINGS) if (rx.test(heading)) return name;
  return heading.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "") || "NOTE";
}

const KNOWN_HEADING = /^(?:allergies|medications|discontinued medications|code status|chief complaint|result|procedure|problems)$/i;
const isHeading = (line: string) =>
  KNOWN_HEADING.test(line.trim()) ||
  /^\s*#{1,6}\s+\S/.test(line) ||
  (/^\s*[A-Z][A-Z0-9 /&(),.'-]{2,60}:?\s*$/.test(line) && /[A-Z]{3}/.test(line));

const headingText = (line: string) => line.replace(/^\s*#{1,6}\s+/, "").replace(/:\s*$/, "").trim();

export function identityHeader(who: { name: string; dob: string | null; mrn: string | null }): string {
  // US order MM/DD/YYYY: the identity check reads the first number as the month.
  const iso = who.dob ? who.dob.slice(0, 10).split("-") : [];
  const dob = iso.length === 3 ? `${iso[1]}/${iso[2]}/${iso[0]}` : "";
  return `Patient: ${who.name}${dob ? `   DOB: ${dob}` : ""}${who.mrn ? `   MRN: ${who.mrn}` : ""}`;
}

/** One document from plain text lines, split into sections at headings. Header lines carry identity. */
export function docFromLines(
  doc_id: string,
  type: string,
  date: string,
  header: string[],
  body: string[],
): ChartDoc {
  // Synthea-style notes put a whole medication list on one semicolon-separated line; split it so each drug is its own line.
  const split: string[] = [];
  let inMeds = false;
  for (const line of body) {
    if (isHeading(line)) inMeds = /medication|^\s*#*\s*meds\b/i.test(line) && !/discontinued/i.test(line);
    if (inMeds && !isHeading(line) && line.includes(";")) split.push(...line.split(";").map((x) => x.trim()).filter(Boolean));
    else split.push(line);
  }
  body = split;
  const lines = [...header, ...body];
  const sections: Section[] = [];
  if (header.length > 0) sections.push({ name: "HEADER", page: 1, line_start: 1, line_end: header.length });
  let current: Section | null = null;
  body.forEach((line, i) => {
    const n = header.length + i + 1;
    if (isHeading(line) || !current) {
      current = { name: isHeading(line) ? sectionName(headingText(line)) : "NOTE", page: 1, line_start: n, line_end: n };
      sections.push(current);
    } else current.line_end = n;
  });
  return { doc_id, type, date, pages: [{ page: 1, lines }], sections };
}

/** A scanned / OCR document keeps its own pages and printed identifiers, so identity checks still apply. */
export function docsFromOcrPages(
  docId: string,
  type: string,
  date: string,
  pages: readonly { page: number; lines: readonly string[] }[],
): ChartDoc {
  const sections: Section[] = [];
  const outPages = pages.map((p) => ({ page: p.page, lines: [...p.lines] }));
  for (const p of outPages) {
    let current: Section | null = null;
    p.lines.forEach((line, i) => {
      const n = i + 1;
      if (/^\s*(patient|name)\s*:/i.test(line) && n <= 6) {
        if (current?.name === "HEADER") current.line_end = n;
        else {
          current = { name: "HEADER", page: p.page, line_start: n, line_end: n };
          sections.push(current);
        }
        return;
      }
      if (isHeading(line) || !current || current.name === "HEADER") {
        current = { name: isHeading(line) ? sectionName(headingText(line)) : "NOTE", page: p.page, line_start: n, line_end: n };
        sections.push(current);
      } else current.line_end = n;
    });
  }
  return { doc_id: docId, type, date, pages: outPages, sections };
}

function decodeNote(r: Json): string {
  for (const c of arr(r.content)) {
    const data = str(rec(rec(c)?.attachment)?.data);
    if (!data) continue;
    try {
      return typeof Buffer !== "undefined" ? Buffer.from(data, "base64").toString("utf8") : atob(data);
    } catch {
      return "";
    }
  }
  return "";
}

function resourceDate(type: string, r: Json): string {
  const period = rec(r.effectivePeriod) ?? rec(r.performedPeriod);
  const raw =
    str(r.effectiveDateTime) ??
    str(r.authoredOn) ??
    str(period?.start) ??
    str(r.performedDateTime) ??
    str(r.issued) ??
    str(r.recordedDate) ??
    str(r.onsetDateTime) ??
    str(r.date) ??
    "";
  return raw.slice(0, 10) || "0000-00-00";
}

export type AdapterInput = {
  who: PatientIdentity;
  dob: string | null;
  resources: readonly FhirRow[];
  ocrDocuments?: readonly { id: string; filename: string; date?: string; pages: readonly { page: number; lines: readonly string[] }[] }[];
};

const STOPPED = new Set(["stopped", "cancelled"]);
const CURRENT_MED = new Set(["active", "on-hold", "intended", "unknown"]);

/** Chart documents for the safety panel, one per FHIR resource / note / OCR document. */
export function chartDocsFromFhir(input: AdapterInput): ChartDoc[] {
  const header = [identityHeader({ name: input.who.name, dob: input.dob, mrn: input.who.mrns[0] ?? null })];
  const docs: ChartDoc[] = [];
  const meds: { date: string; line: string; stopped: boolean; id: string }[] = [];

  for (const row of input.resources) {
    const r = rec(row.mapped ?? row.resource);
    if (!r) continue;
    const type = row.resourceType;
    const id = `${type}/${row.fhirId}`;
    const date = resourceDate(type, r);
    if (type === "AllergyIntolerance") {
      const name = conceptText(r.code) ?? "Documented allergy";
      const reactions = arr(r.reaction)
        .flatMap((x) => arr(rec(x)?.manifestation).map((m) => conceptText(m)))
        .filter((x): x is string => Boolean(x));
      const status = conceptText(r.clinicalStatus);
      const line = `${name}${reactions.length ? ` — ${reactions.join(", ")}` : ""}${status && !/active/i.test(status) ? ` (${status})` : ""}`;
      docs.push(docFromLines(id, "Allergy list", date, header, ["Allergies", line]));
    } else if (type === "MedicationRequest" || type === "MedicationStatement") {
      const name = conceptText(r.medicationCodeableConcept) ?? str(rec(r.medicationReference)?.display);
      // Only current orders form the list; completed / historical prescriptions are not current medications.
      if (!name) continue;
      const status = (str(r.status) ?? "active").toLowerCase();
      if (!CURRENT_MED.has(status) && !STOPPED.has(status)) continue;
      const stopped = STOPPED.has(status);
      const held = status === "on-hold";
      meds.push({ date, id, stopped, line: `${name}${held ? " (on hold)" : ""}${stopped ? ` (${status})` : ""}` });
    } else if (type === "Observation") {
      const name = conceptText(r.code) ?? "Observation";
      const q = rec(r.valueQuantity);
      const value = q && q.value !== undefined ? `${String(q.value)}${str(q.unit) ? ` ${str(q.unit)}` : ""}` : str(r.valueString) ?? conceptText(r.valueCodeableConcept);
      if (!value) continue;
      docs.push(docFromLines(id, "Laboratory report", date, header, ["RESULT", `${name}: ${value}`]));
    } else if (type === "Procedure") {
      const name = conceptText(r.code) ?? "Procedure";
      docs.push(docFromLines(id, "Procedure record", date, header, ["PROCEDURE", name]));
    } else if (type === "DiagnosticReport") {
      const name = conceptText(r.code) ?? "Diagnostic report";
      const conclusion = str(r.conclusion);
      docs.push(docFromLines(id, `${name} report`, date, header, ["RESULT", name, ...(conclusion ? conclusion.split(/\r?\n/) : [])]));
    } else if (type === "Condition") {
      const name = conceptText(r.code);
      if (name) docs.push(docFromLines(id, "Problem list", date, header, ["PROBLEMS", name]));
    } else if (type === "DocumentReference") {
      const text = decodeNote(r);
      if (!text.trim()) continue;
      const title = conceptText(r.type) ?? "Clinical note";
      docs.push(docFromLines(id, title, date, header, text.split(/\r?\n/)));
    }
  }

  // Structured FHIR medications are one reconciled list (the newest medication date), plus stopped orders as discontinued lines.
  const active = [...new Map(meds.filter((m) => !m.stopped).map((m) => [m.line.toLowerCase(), m])).values()];
  const stopped = meds.filter((m) => m.stopped);
  const newestMed = (xs: typeof meds) => xs.map((m) => m.date).sort().at(-1) ?? "0000-00-00";
  if (active.length > 0) docs.push(docFromLines("MedicationList/fhir", "Medication list", newestMed(active), header, ["MEDICATIONS", ...active.map((m) => m.line)]));
  if (stopped.length > 0) docs.push(docFromLines("MedicationStopped/fhir", "Medication list", newestMed(stopped), header, ["DISCONTINUED MEDICATIONS", ...stopped.map((m) => `Discontinued: ${m.line}`)]));

  for (const o of input.ocrDocuments ?? []) {
    docs.push(docsFromOcrPages(`OCR/${o.filename || o.id}`, "Scanned document (OCR)", o.date ?? "0000-00-00", o.pages));
  }
  return docs;
}

// ---------------------------------------------------------------- panel payload

export type PanelFact = { text: string; date: string; source: string };
export type SafetyPanelView = {
  chiefComplaint: string | null;
  chiefComplaintSource: string | null;
  codeStatus: { facts: PanelFact[]; conflict: string | null };
  allergies: { facts: PanelFact[]; conflict: string | null };
  medications: {
    list: PanelFact[];
    conflicts: { drug: string; current: PanelFact | null; others: PanelFact[] }[];
  };
  complaint: {
    text: string;
    groups: string[];
    topics: { topic: string; label: string; facts: PanelFact[] }[];
  } | null;
  identityWarning: string | null;
};

const nonBlank = (f: { text: string }) => f.text.trim().length > 0;
const fact = (f: { text: string; date: string; doc_id: string; page: number; line: number }): PanelFact => ({
  text: f.text.replace(/\s+/g, " ").trim(),
  date: f.date === "0000-00-00" ? "" : f.date,
  source: `${f.doc_id} p${f.page}.l${f.line}`,
});

export function buildSafetyPanelView(
  docs: ChartDoc[],
  who: PatientIdentity,
  complaint: { text: string; source: string | null } | null,
): SafetyPanelView {
  const panel: SafetyPanel = safetyPanel(docs, who, complaint ? { chiefComplaint: complaint.text } : {});
  return {
    chiefComplaint: complaint?.text ?? null,
    chiefComplaintSource: complaint?.source ?? null,
    codeStatus: { facts: panel.codeStatus.facts.filter(nonBlank).map(fact), conflict: panel.codeStatus.conflict },
    allergies: { facts: panel.allergies.facts.filter(nonBlank).map(fact), conflict: panel.allergies.conflict },
    medications: {
      list: panel.medications.list.filter(nonBlank).map(fact),
      conflicts: panel.medications.conflicts.map((c) => ({
        drug: c.drug,
        current: c.current ? fact(c.current) : null,
        others: c.others.map(fact),
      })),
    },
    complaint: panel.complaint
      ? {
          text: panel.complaint.text,
          groups: panel.complaint.groups,
          topics: panel.complaint.topics.map((t) => ({ topic: t.topic, label: t.label, facts: t.facts.map(fact) })),
        }
      : null,
    identityWarning: panel.identityWarning,
  };
}

/** Everything the sidebar needs for one patient, from already-loaded records. */
export function safetyPanelForRecords(input: AdapterInput & { chiefComplaint: { text: string; source: string | null } | null }): SafetyPanelView {
  return buildSafetyPanelView(chartDocsFromFhir(input), input.who, input.chiefComplaint);
}
