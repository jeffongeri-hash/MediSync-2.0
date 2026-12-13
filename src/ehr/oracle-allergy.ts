// Body for Oracle Health `PUT /AllergyIntolerance/{ID}`.
// Missing fields clear data, so the current chart is the base. The accepted line may replace the code,
// status, category, criticality, onset, and a coded reaction. Notes keep `id` and `text` only: an author
// is rejected on update. NDF-RT and other non-SNOMED codings are not sent, and a manifestation whose
// SNOMED code is not numeric is omitted rather than written as a coding.
import type { Json } from "@/ehr/shape";

const SNOMED = "http://snomed.info/sct";
const ALLERGY_CATEGORY: Record<string, number> = { medication: 0, food: 1, environment: 2 };
const ALLERGY_CRITICALITY = new Set(["low", "high", "unable-to-assess"]);
const ALLERGY_SEVERITY = new Set(["mild", "moderate", "severe"]);
const ALLERGY_CLINICAL = new Set(["active", "inactive", "resolved"]);
const ALLERGY_VERIFICATION = new Set(["unconfirmed", "confirmed", "entered-in-error"]);

export function oracleAllergyUpdate(current: Json, incoming: Json): Json {
  const out: Json = { resourceType: "AllergyIntolerance" };
  const id = text(current.id) ?? text(incoming.id);
  if (id) out.id = id;
  const patient = localReference(current.patient) ?? localReference(incoming.patient);
  if (patient) out.patient = patient;
  const code = snomedConcept(incoming.code) ?? snomedConcept(current.code);
  if (code) out.code = code;
  const clinical =
    codedStatus(incoming.clinicalStatus, ALLERGY_CLINICAL) ??
    codedStatus(current.clinicalStatus, ALLERGY_CLINICAL);
  if (clinical) out.clinicalStatus = clinical;
  const verification =
    codedStatus(incoming.verificationStatus, ALLERGY_VERIFICATION) ??
    codedStatus(current.verificationStatus, ALLERGY_VERIFICATION);
  if (verification) out.verificationStatus = verification;
  const category = allergyCategory(incoming.category) ?? allergyCategory(current.category);
  if (category) out.category = [category];
  const criticality =
    enumValue(incoming.criticality, ALLERGY_CRITICALITY) ??
    enumValue(current.criticality, ALLERGY_CRITICALITY);
  if (criticality) out.criticality = criticality;
  const type =
    incoming.type === "allergy" || incoming.type === "intolerance" ? incoming.type : current.type;
  if (type === "allergy" || type === "intolerance") out.type = type;
  const onset = dateTime(incoming.onsetDateTime) ?? dateTime(current.onsetDateTime);
  if (onset) out.onsetDateTime = onset;
  const recorded = dateTime(incoming.recordedDate) ?? dateTime(current.recordedDate);
  if (recorded) out.recordedDate = recorded;
  const recorder = localReference(current.recorder) ?? localReference(incoming.recorder);
  if (recorder) out.recorder = recorder;
  const encounter = localReference(current.encounter) ?? localReference(incoming.encounter);
  if (encounter && String(encounter.reference).startsWith("Encounter/")) out.encounter = encounter;
  const note = oracleNotes(current.note, incoming.note);
  if (note.length) out.note = note;
  const reaction = oracleReaction(incoming.reaction) ?? oracleReaction(current.reaction);
  if (reaction) out.reaction = reaction;
  return out;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function localReference(value: unknown): Json | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const reference = (value as Json).reference;
  if (typeof reference !== "string") return null;
  if (
    !/^(Patient|Encounter|Practitioner|PractitionerRole|RelatedPerson)\//.test(reference) &&
    !reference.startsWith("#")
  )
    return null;
  return { reference };
}

function snomedConcept(value: unknown): Json | null {
  if (typeof value !== "object" || value === null) return null;
  const concept = value as Json;
  const coding = Array.isArray(concept.coding) ? concept.coding : [];
  const snomed = coding.find((c): c is Json => {
    if (typeof c !== "object" || c === null) return false;
    const row = c as Json;
    return row.system === SNOMED && typeof row.code === "string" && /^[0-9]+$/.test(row.code);
  });
  const label = text(concept.text);
  if (!snomed && !label) return null;
  const out: Json = {};
  if (snomed) {
    const row: Json = { system: SNOMED, code: snomed.code };
    if (text(snomed.display)) row.display = snomed.display;
    out.coding = [row];
  }
  if (label) out.text = label;
  return out;
}

function codedStatus(value: unknown, allowed: Set<string>): Json | null {
  if (typeof value !== "object" || value === null || !Array.isArray((value as Json).coding))
    return null;
  for (const coding of (value as Json).coding as unknown[]) {
    if (typeof coding !== "object" || coding === null) continue;
    const row = coding as Json;
    if (typeof row.system !== "string" || typeof row.code !== "string" || !allowed.has(row.code))
      continue;
    return { coding: [{ system: row.system, code: row.code }] };
  }
  return null;
}

function allergyCategory(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const found = value.filter(
    (item): item is string => typeof item === "string" && item in ALLERGY_CATEGORY,
  );
  found.sort((a, b) => ALLERGY_CATEGORY[a]! - ALLERGY_CATEGORY[b]!);
  return found[0] ?? null;
}

function enumValue(value: unknown, allowed: Set<string>): string | null {
  return typeof value === "string" && allowed.has(value) ? value : null;
}

function dateTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T00:00:00Z`;
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return value;
  return null;
}

function oracleNotes(current: unknown, incoming: unknown): Json[] {
  const notes: Json[] = [];
  const seen = new Set<string>();
  const add = (value: unknown, trustId: boolean) => {
    if (!Array.isArray(value)) return;
    for (const item of value) {
      if (typeof item !== "object" || item === null) continue;
      const row = item as Json;
      const body = text(row.text);
      if (!body) continue;
      const key = body.trim();
      if (seen.has(key)) continue;
      seen.add(key);
      const note: Json = { text: body };
      if (trustId && text(row.id)) note.id = row.id;
      notes.push(note);
    }
  };
  add(current, true);
  add(incoming, false);
  return notes;
}

function oracleReaction(value: unknown): Json[] | null {
  if (!Array.isArray(value)) return null;
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Json;
    const manifestations = Array.isArray(row.manifestation) ? row.manifestation : [];
    const concept = manifestations.map(snomedConcept).find((c) => c && Array.isArray(c.coding));
    if (!concept) continue;
    const reaction: Json = { manifestation: [concept] };
    if (enumValue(row.severity, ALLERGY_SEVERITY)) reaction.severity = row.severity;
    return [reaction];
  }
  return null;
}
