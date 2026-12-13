// Dry-run write-back (Phase 5): what accepted or edited reconcile lines WOULD write to the launching EHR, checked
// against its CapabilityStatement. Pure; the package is shown and downloadable, never sent anywhere.
import type { Db } from "@/db";
import { supports, type CapabilitySummary } from "@/smart/capability";

type Json = Record<string, unknown>;

export type WriteDecision = { action: "ACCEPT" | "REJECT" | "EDIT"; editedResource: unknown };

/** One reconcile line with the rows behind it (mapped copies) and its latest decision. */
export type WriteItem = {
  id: string;
  ordinal: number;
  category: string;
  /** SAME, CHANGED, NEW or CURRENT_ONLY (reconcile match kind). */
  match: string;
  display: string;
  current: { resourceType: string; fhirId: string; versionId?: string | null } | null;
  incoming: { resourceType: string; resource: Json } | null;
  decision: WriteDecision | null;
};

export type WriteCandidate = {
  itemId: string;
  ordinal: number;
  category: string;
  display: string;
  decision: "ACCEPT" | "EDIT";
  interaction: "create" | "update";
  resourceType: string;
  /** "fhir": the server declares the interaction; "export-package": it does not, so only the Phase 3 export carries it. */
  path: "fhir" | "export-package";
  reason: string;
};

export type WritePackage = {
  dryRun: true;
  runId: string;
  generatedAt: string;
  capabilityFrom: string | null;
  candidates: WriteCandidate[];
  /** Only the "fhir" candidates, as the transaction a real write-back would send. */
  bundle: {
    resourceType: "Bundle";
    type: "transaction";
    entry: { request: { method: "POST" | "PUT"; url: string }; resource: Json }[];
  };
};

/** Type of a relative or absolute FHIR reference, ignoring a trailing `_history` segment. */
function referenceType(reference: string): string | null {
  if (!reference.includes("://")) {
    const rel = /^\/?([A-Za-z][A-Za-z0-9]*)\/[^/]+/.exec(reference);
    return rel ? rel[1]! : null;
  }
  try {
    const abs = /\/([A-Za-z][A-Za-z0-9]*)\/[^/]+(?:\/_history\/[^/]+)?\/?$/.exec(
      new URL(reference).pathname,
    );
    return abs ? abs[1]! : null;
  } catch {
    return null;
  }
}

/**
 * The resource as it would be written for the launched patient: no id or meta (the server assigns them), every
 * patient reference pointed at the launched patient (relative or absolute), and every other reference reduced to
 * its display. The outside chart's encounters, practitioners, and medications do not exist on the target server.
 * A contained reference (`#id`) stays, because it points inside this resource.
 */
/** The launching chart: encounter and practitioner that exist on the target EHR. */
export type ChartContext = {
  /** SMART encounter id, `Encounter/{id}`, or an absolute reference on the launching server. */
  encounter?: string | null;
  /** `fhirUser` of the logged-in practitioner. */
  practitioner?: string | null;
};

/** `97953477` or `.../Encounter/97953477` → `Encounter/97953477`. Bare ids are only accepted for Encounter. */
export function asTypeRef(value: string | null | undefined, type: string): string | null {
  if (!value?.trim()) return null;
  const raw = value.trim();
  if (new RegExp(`^${type}/[^/]+$`).test(raw)) return raw;
  try {
    const id = new RegExp(`/${type}/([^/]+)$`).exec(new URL(raw).pathname)?.[1];
    if (id) return `${type}/${id}`;
  } catch {
    // not an absolute URL
  }
  if (type === "Encounter" && /^[A-Za-z0-9\-.]{1,64}$/.test(raw)) return `Encounter/${raw}`;
  return null;
}

export function retarget(
  resource: Json,
  patientRef: string,
  keepId?: string,
  chart?: ChartContext,
): Json {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (typeof node !== "object" || node === null) return node;
    const o = node as Json;
    if (typeof o.reference === "string") {
      if (o.reference.startsWith("#")) return o;
      const type = referenceType(o.reference);
      if (type === "Patient") return { ...o, reference: patientRef };
      const { reference: _reference, ...rest } = o;
      void _reference;
      return {
        ...rest,
        display: (rest.display as string | undefined) ?? `${type ?? "Related"} record not included`,
      };
    }
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, walk(v)]));
  };
  const { id: _id, meta: _meta, ...rest } = resource;
  void _id;
  void _meta;
  const out = scrubOutbound(sanitizeCodings(walk(rest) as Json), chart);
  return keepId ? { resourceType: resource.resourceType, id: keepId, ...out } : out;
}

/**
 * A Condition create Oracle accepted had no note. A note whose author reference was stripped (Epic
 * practitioner, display only) makes the resource store return HTTP 500, so those notes are omitted.
 * MedicationRequest creates follow Oracle's documented body: active, reported, one dosage, no requester.
 */
function scrubOutbound(resource: Json, chart?: ChartContext): Json {
  if (Array.isArray(resource.note)) {
    const notes = resource.note.flatMap((item) => {
      if (typeof item !== "object" || item === null) return [];
      const note = { ...(item as Json) };
      const author = note.authorReference;
      const reference = author && typeof author === "object" ? (author as Json).reference : undefined;
      if (typeof reference !== "string" || !reference.trim()) return [];
      return [note];
    });
    if (notes.length) resource.note = notes;
    else delete resource.note;
  }
  if (resource.resourceType === "MedicationRequest") return oracleMedicationRequest(resource, chart);
  if (resource.resourceType !== "MedicationStatement") return resource;
  const encounter = referenceOf(resource.encounter) ?? asTypeRef(chart?.encounter, "Encounter");
  if (encounter) resource.encounter = { reference: encounter };
  else delete resource.encounter;
  const requester =
    referenceOf(resource.requester) ??
    asTypeRef(chart?.practitioner, "Practitioner") ??
    asTypeRef(chart?.practitioner, "PractitionerRole");
  if (requester) resource.requester = { reference: requester };
  else delete resource.requester;
  if (typeof resource.intent !== "string" || !resource.intent.trim()) resource.intent = "order";
  if (typeof resource.status !== "string" || !resource.status.trim()) resource.status = "active";
  const concept = medicationConcept(resource);
  if (concept) resource.medicationCodeableConcept = concept;
  delete resource.medicationReference;
  const reported = resource.reportedReference;
  const reportedRef =
    reported && typeof reported === "object" ? (reported as Json).reference : undefined;
  if (typeof reportedRef !== "string" || !reportedRef.trim()) delete resource.reportedReference;
  if (typeof resource.reportedBoolean !== "boolean") resource.reportedBoolean = true;
  const dosage = oracleDosage(resource);
  if (dosage) resource.dosageInstruction = [dosage];
  else delete resource.dosageInstruction;
  return resource;
}

const UCUM = "http://unitsofmeasure.org";
const RXNORM = "http://www.nlm.nih.gov/research/umls/rxnorm";
const GTS = "http://terminology.hl7.org/CodeSystem/v3-GTSAbbreviation";

/**
 * Body for Oracle Health `POST /MedicationRequest`.
 * https://docs.oracle.com/en/industries/health/millennium-platform-apis/mfrap/op-medicationrequest-post.html
 * Required: status `active`, intent `order` or `plan`, reportedBoolean `true`, medication text or one coding,
 * and a Patient subject. requester, category, authoredOn, and courseOfTherapyType are not create fields.
 * dosageInstruction is one element. route, site, and timing.code are coding-only. doseAndRate is one
 * SimpleQuantity or omitted. dispenseRequest.quantity has no unit.
 */
function oracleMedicationRequest(resource: Json, chart?: ChartContext): Json {
  const out: Json = {
    resourceType: "MedicationRequest",
    status: "active",
    intent: resource.intent === "plan" ? "plan" : "order",
    doNotPerform: false,
    reportedBoolean: true,
  };
  const concept = oracleMedicationConcept(medicationConcept(resource));
  if (concept) out.medicationCodeableConcept = concept;
  const subject = referenceOf(resource.subject);
  if (subject) out.subject = { reference: subject };
  const encounter = referenceOf(resource.encounter) ?? asTypeRef(chart?.encounter, "Encounter");
  if (encounter) out.encounter = { reference: encounter };
  const dosage = oracleDosage(resource);
  if (dosage) out.dosageInstruction = [dosage];
  const dispense = oracleDispense(resource.dispenseRequest);
  if (dispense) out.dispenseRequest = dispense;
  const substitution = resource.substitution;
  if (
    typeof substitution === "object" &&
    substitution !== null &&
    typeof (substitution as Json).allowedBoolean === "boolean"
  ) {
    out.substitution = { allowedBoolean: (substitution as Json).allowedBoolean };
  }
  return out;
}

function oracleMedicationConcept(concept: Json | null): Json | null {
  if (!concept) return null;
  const text = typeof concept.text === "string" && concept.text.trim() ? concept.text.trim() : "";
  const rows = Array.isArray(concept.coding) ? concept.coding : [];
  const coded = rows.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const row = item as Json;
    const system = typeof row.system === "string" ? row.system.trim() : "";
    const code = typeof row.code === "string" ? row.code.trim() : "";
    if (!system || !code) return [];
    const rx = system === RXNORM || system === "urn:oid:2.16.840.1.113883.6.88";
    return [{ system: rx ? RXNORM : system, code, rx }];
  });
  const chosen = coded.find((row) => row.rx) ?? coded[0];
  const out: Json = {};
  if (chosen) out.coding = [{ system: chosen.system, code: chosen.code }];
  if (text) out.text = text;
  return out.coding || out.text ? out : null;
}

function oracleDosage(resource: Json): Json | null {
  if (!Array.isArray(resource.dosageInstruction)) return null;
  const first = resource.dosageInstruction.find((dose) => typeof dose === "object" && dose !== null) as Json | undefined;
  if (!first) return null;
  const shaped: Json = {};
  if (typeof first.text === "string" && first.text.trim()) shaped.text = first.text.trim();
  const extra = Array.isArray(first.additionalInstruction)
    ? first.additionalInstruction.find(
        (item) => typeof item === "object" && item !== null && typeof (item as Json).text === "string" && (item as Json).text !== "",
      )
    : null;
  if (extra) shaped.additionalInstruction = [{ text: String((extra as Json).text).trim() }];
  const timing = oracleTiming(first.timing);
  if (timing) shaped.timing = timing;
  if (first.asNeededBoolean === true) shaped.asNeededBoolean = true;
  else {
    const reason = codedOnly(first.asNeededCodeableConcept, true);
    if (reason) shaped.asNeededCodeableConcept = reason;
  }
  const site = codedOnly(first.site, false);
  if (site) shaped.site = site;
  const route = codedOnly(first.route, false);
  if (route) shaped.route = route;
  const rates = Array.isArray(first.doseAndRate) ? first.doseAndRate : [];
  const quantity = rates.map((rate) => (typeof rate === "object" && rate !== null ? doseQuantity(rate as Json) : null)).find(Boolean);
  if (quantity) shaped.doseAndRate = [{ doseQuantity: quantity }];
  return shaped.text || shaped.doseAndRate || shaped.route || shaped.timing || shaped.additionalInstruction ? shaped : null;
}

function oracleTiming(value: unknown): Json | null {
  if (typeof value !== "object" || value === null) return null;
  const timing = value as Json;
  const out: Json = {};
  const repeat = timing.repeat;
  if (typeof repeat === "object" && repeat !== null) {
    const source = repeat as Json;
    const next: Json = {};
    const bounds = source.boundsPeriod;
    if (typeof bounds === "object" && bounds !== null) {
      const period = bounds as Json;
      const start = dateTime(period.start);
      const end = dateTime(period.end);
      const boundsPeriod: Json = {};
      if (start) boundsPeriod.start = start;
      if (end) boundsPeriod.end = end;
      if (start || end) next.boundsPeriod = boundsPeriod;
    }
    if (typeof source.count === "number" && Number.isFinite(source.count)) next.count = source.count;
    const unit = typeof source.durationUnit === "string" ? source.durationUnit : "";
    if (typeof source.duration === "number" && Number.isFinite(source.duration) && /^[a-zA-Z]+$/.test(unit)) {
      next.duration = source.duration;
      next.durationUnit = unit;
    }
    if (Object.keys(next).length) out.repeat = next;
  }
  const code = codedOnly(typeof timing.code === "object" && timing.code !== null ? timing.code : null, false);
  if (code) {
    const coding = (code.coding as Json[])[0];
    if (!coding || coding.system === GTS || coding.system === "http://hl7.org/fhir/v3/GTSAbbreviation") {
      if (coding && coding.system !== GTS) coding.system = GTS;
      out.code = code;
    }
  }
  return Object.keys(out).length ? out : null;
}

function oracleDispense(value: unknown): Json | null {
  if (typeof value !== "object" || value === null) return null;
  const source = value as Json;
  const out: Json = {};
  if (typeof source.numberOfRepeatsAllowed === "number" && Number.isFinite(source.numberOfRepeatsAllowed)) {
    out.numberOfRepeatsAllowed = source.numberOfRepeatsAllowed;
  }
  const quantity = source.quantity;
  if (typeof quantity === "object" && quantity !== null && typeof (quantity as Json).value === "number") {
    const qty = quantity as Json;
    const mapped = typeof qty.unit === "string" ? ucum(qty.unit) : typeof qty.code === "string" ? ucum(qty.code) : null;
    if (mapped) out.quantity = { value: qty.value, system: UCUM, code: mapped.code };
  }
  return Object.keys(out).length ? out : null;
}

/** Route, site, and timing codes. `text` is kept only where the create operation documents it. */
function codedOnly(value: unknown, keepText: boolean): Json | null {
  if (typeof value !== "object" || value === null) return null;
  const concept = value as Json;
  const coding = Array.isArray(concept.coding)
    ? concept.coding.flatMap((item) => {
        if (typeof item !== "object" || item === null) return [];
        const row = item as Json;
        const system = typeof row.system === "string" ? row.system.trim() : "";
        const code = typeof row.code === "string" ? row.code.trim() : "";
        if (!system || !code || /\s/.test(code)) return [];
        return [{ system, code }];
      })
    : [];
  if (coding.length === 0) return null;
  const out: Json = { coding: [coding[0]] };
  if (keepText && typeof concept.text === "string" && concept.text.trim()) out.text = concept.text.trim();
  return out;
}

function doseQuantity(rate: Json): Json | null {
  const quantity = rate.doseQuantity;
  if (typeof quantity !== "object" || quantity === null || typeof (quantity as Json).value !== "number") return null;
  const qty = quantity as Json;
  const out: Json = { value: qty.value };
  const unit = typeof qty.unit === "string" ? qty.unit : typeof qty.code === "string" ? qty.code : "";
  if (!unit.trim()) return out;
  const mapped = ucum(unit);
  if (!mapped) return null;
  out.unit = mapped.unit;
  out.system = UCUM;
  out.code = mapped.code;
  return out;
}

function ucum(unit: string): { unit: string; code: string } | null {
  const key = unit.trim().toLowerCase();
  const known: Record<string, { unit: string; code: string }> = {
    mg: { unit: "mg", code: "mg" },
    milligram: { unit: "mg", code: "mg" },
    g: { unit: "g", code: "g" },
    gram: { unit: "g", code: "g" },
    mcg: { unit: "ug", code: "ug" },
    ug: { unit: "ug", code: "ug" },
    ml: { unit: "mL", code: "mL" },
    milliliter: { unit: "mL", code: "mL" },
    milliliters: { unit: "mL", code: "mL" },
    l: { unit: "L", code: "L" },
    tab: { unit: "tabs", code: "tbl" },
    tabs: { unit: "tabs", code: "tbl" },
    tablet: { unit: "tabs", code: "tbl" },
    tablets: { unit: "tabs", code: "tbl" },
  };
  if (known[key]) return known[key];
  if (/^[A-Za-z0-9.[\]/%{}]{1,20}$/.test(unit.trim())) return { unit: unit.trim(), code: unit.trim() };
  return null;
}

function referenceOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const reference = (value as Json).reference;
  return typeof reference === "string" && reference.trim() ? reference.trim() : null;
}

function medicationConcept(resource: Json): Json | null {
  if (hasConcept(resource.medicationCodeableConcept)) return resource.medicationCodeableConcept as Json;
  const ref = resource.medicationReference;
  if (typeof ref !== "object" || ref === null) return null;
  const reference = (ref as Json).reference;
  if (typeof reference === "string" && reference.startsWith("#")) {
    const id = reference.slice(1);
    const contained = Array.isArray(resource.contained) ? resource.contained : [];
    const med = contained.find(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        (item as Json).resourceType === "Medication" &&
        (item as Json).id === id,
    ) as Json | undefined;
    if (med && hasConcept(med.code)) return med.code as Json;
  }
  const display = (ref as Json).display;
  return typeof display === "string" && display.trim() ? { text: display.trim() } : null;
}

function hasConcept(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const concept = value as Json;
  return (
    (typeof concept.text === "string" && concept.text.trim().length > 0) ||
    (Array.isArray(concept.coding) && concept.coding.length > 0)
  );
}

const SNOMED = "http://snomed.info/sct";

function snomedSystem(system: string): boolean {
  return system === SNOMED || system.endsWith("snomed.info/sct") || system === "urn:oid:2.16.840.1.113883.6.96";
}

/**
 * A SNOMED coding whose code is not digits (Epic sometimes puts the display text in `code`) is not a code.
 * Move that text onto the concept and drop the coding, so the target server does not reject it.
 */
export function sanitizeCodings(node: unknown): Json {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value !== "object" || value === null) return value;
    const o = value as Json;
    const next: Json = {};
    for (const [key, child] of Object.entries(o)) next[key] = walk(child);
    if (!Array.isArray(next.coding)) return next;
    const kept: unknown[] = [];
    let text = typeof next.text === "string" ? next.text : "";
    for (const coding of next.coding) {
      if (typeof coding !== "object" || coding === null) {
        kept.push(coding);
        continue;
      }
      const c = coding as Json;
      const system = typeof c.system === "string" ? c.system : "";
      const code = typeof c.code === "string" ? c.code : "";
      if (snomedSystem(system) && code && !/^[0-9]+$/.test(code)) {
        if (!text) text = typeof c.display === "string" && c.display ? c.display : code;
        continue;
      }
      kept.push(c);
    }
    if (kept.length) next.coding = kept;
    else delete next.coding;
    if (text) next.text = text;
    return next;
  };
  return walk(node) as Json;
}

/**
 * PUT body: the target's current resource, with the accepted fields overlaid. `note` and a real reference
 * on the target are kept when the accepted copy omitted them (retarget turns foreign references into display).
 */
export function mergeForUpdate(current: Json, incoming: Json): Json {
  const out: Json = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (key === "id" || key === "meta" || key === "resourceType") continue;
    if (value == null) continue;
    if (key === "note") {
      if (Array.isArray(value) && value.length > 0) out.note = value;
      continue;
    }
    if (displayOnly(value) && hasReference(current[key])) continue;
    out[key] = value;
  }
  delete out.meta;
  return out;
}

function displayOnly(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value) && typeof (value as Json).reference !== "string";
}

function hasReference(value: unknown): boolean {
  return typeof value === "object" && value !== null && typeof (value as Json).reference === "string";
}

const ALLERGY_CATEGORY: Record<string, number> = { medication: 0, food: 1, environment: 2 };
const ALLERGY_CRITICALITY = new Set(["low", "high", "unable-to-assess"]);
const ALLERGY_SEVERITY = new Set(["mild", "moderate", "severe"]);
const ALLERGY_CLINICAL = new Set(["active", "inactive", "resolved"]);
const ALLERGY_VERIFICATION = new Set(["unconfirmed", "confirmed", "entered-in-error"]);

/**
 * Body for Oracle Health `PUT /AllergyIntolerance/{ID}`.
 * Missing fields clear data, so the current chart is the base. The accepted line may replace the code,
 * status, category, criticality, onset, and a coded reaction. Notes keep `id` and `text` only: an author
 * is rejected on update. NDF-RT and other non-SNOMED codings are not sent, and a manifestation whose
 * SNOMED code is not numeric is omitted rather than written as a coding.
 */
export function oracleAllergyUpdate(current: Json, incoming: Json): Json {
  const out: Json = { resourceType: "AllergyIntolerance" };
  const id = text(current.id) ?? text(incoming.id);
  if (id) out.id = id;
  const patient = localReference(current.patient) ?? localReference(incoming.patient);
  if (patient) out.patient = patient;
  const code = snomedConcept(incoming.code) ?? snomedConcept(current.code);
  if (code) out.code = code;
  const clinical = codedStatus(incoming.clinicalStatus, ALLERGY_CLINICAL) ?? codedStatus(current.clinicalStatus, ALLERGY_CLINICAL);
  if (clinical) out.clinicalStatus = clinical;
  const verification =
    codedStatus(incoming.verificationStatus, ALLERGY_VERIFICATION) ??
    codedStatus(current.verificationStatus, ALLERGY_VERIFICATION);
  if (verification) out.verificationStatus = verification;
  const category = allergyCategory(incoming.category) ?? allergyCategory(current.category);
  if (category) out.category = [category];
  const criticality = enumValue(incoming.criticality, ALLERGY_CRITICALITY) ?? enumValue(current.criticality, ALLERGY_CRITICALITY);
  if (criticality) out.criticality = criticality;
  const type = incoming.type === "allergy" || incoming.type === "intolerance" ? incoming.type : current.type;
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
  if (!/^(Patient|Encounter|Practitioner|PractitionerRole|RelatedPerson)\//.test(reference) && !reference.startsWith("#"))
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
  if (typeof value !== "object" || value === null || !Array.isArray((value as Json).coding)) return null;
  for (const coding of (value as Json).coding as unknown[]) {
    if (typeof coding !== "object" || coding === null) continue;
    const row = coding as Json;
    if (typeof row.system !== "string" || typeof row.code !== "string" || !allowed.has(row.code)) continue;
    return { coding: [{ system: row.system, code: row.code }] };
  }
  return null;
}

function allergyCategory(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const found = value.filter((item): item is string => typeof item === "string" && item in ALLERGY_CATEGORY);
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

/**
 * `If-Match: W/"<version>"` for a FHIR update. `meta.versionId` wins. Oracle's API gateway ETag is a
 * hash of the representation and is rejected with HTTP 400; the version id is the precondition that works.
 * The ETag is used only when the resource has no versionId.
 */
export function ifMatchHeader(etag: string | null | undefined, versionId: string | null | undefined): string | null {
  const raw = versionId?.trim() || etag?.trim() || "";
  if (!raw) return null;
  if (raw.startsWith("W/")) return raw;
  const quoted = raw.startsWith('"') ? raw : `"${raw.replaceAll('"', "")}"`;
  return `W/${quoted}`;
}

export function buildWritePackage(input: {
  runId: string;
  items: WriteItem[];
  capability: CapabilitySummary | null;
  fhirPatientId: string;
  now: Date;
  encounter?: string | null;
  practitioner?: string | null;
}): WritePackage {
  const patientRef = `Patient/${input.fhirPatientId}`;
  const chart: ChartContext = { encounter: input.encounter, practitioner: input.practitioner };
  const candidates: WriteCandidate[] = [];
  const entry: WritePackage["bundle"]["entry"] = [];
  for (const it of input.items) {
    const d = it.decision;
    if (!d || d.action === "REJECT") continue;
    // Accepting a line that is the same on both sides changes nothing.
    if (d.action === "ACCEPT" && it.match === "SAME") continue;
    const body = d.action === "EDIT" ? (d.editedResource as Json | null) : it.incoming?.resource;
    // Accepting a line with no incoming row confirms the current chart: nothing to write.
    if (!body || typeof body.resourceType !== "string") continue;
    const type = body.resourceType;
    const update = !!it.current;
    if (update && it.current!.resourceType !== type) {
      candidates.push({
        ...base(it, d.action),
        interaction: "update",
        resourceType: type,
        path: "export-package",
        reason: `the chart holds this as ${it.current!.resourceType}; a ${type} cannot update it`,
      });
      continue;
    }
    const interaction = update ? "update" : "create";
    const allowed = supports(input.capability, type, interaction);
    candidates.push({
      ...base(it, d.action),
      interaction,
      resourceType: type,
      path: allowed ? "fhir" : "export-package",
      reason: allowed
        ? `server declares ${interaction} for ${type}`
        : input.capability
          ? `server does not declare ${interaction} for ${type}`
          : "server CapabilityStatement not available",
    });
    if (allowed)
      entry.push(
        update
          ? {
              request: { method: "PUT", url: `${type}/${it.current!.fhirId}` },
              resource: retarget(body, patientRef, it.current!.fhirId, chart),
            }
          : { request: { method: "POST", url: type }, resource: retarget(body, patientRef, undefined, chart) },
      );
  }
  return {
    dryRun: true,
    runId: input.runId,
    generatedAt: input.now.toISOString(),
    capabilityFrom: input.capability?.iss ?? null,
    candidates,
    bundle: { resourceType: "Bundle", type: "transaction", entry },
  };
}

function versionOf(mapped: unknown): string | null {
  const meta = mapped && typeof mapped === "object" ? (mapped as Json).meta : null;
  const version = meta && typeof meta === "object" ? (meta as Json).versionId : null;
  return typeof version === "string" && version.trim() ? version : null;
}

const base = (it: WriteItem, decision: "ACCEPT" | "EDIT") => ({
  itemId: it.id,
  ordinal: it.ordinal,
  category: it.category,
  display: it.display,
  decision,
});

/** Loads a run's lines, rows and latest decisions for buildWritePackage. */
export async function loadWriteItems(db: Db, runId: string): Promise<WriteItem[]> {
  const run = await db.reconciliationRun.findUniqueOrThrow({
    where: { id: runId },
    include: {
      items: {
        orderBy: { ordinal: "asc" },
        include: {
          currentRow: { select: { resourceType: true, fhirId: true, mapped: true } },
          incomingRow: { select: { resourceType: true, mapped: true } },
        },
      },
      decisions: { where: { itemId: { not: null } }, orderBy: { id: "asc" } },
    },
  });
  const latest = new Map<string, (typeof run.decisions)[number]>();
  for (const d of run.decisions) latest.set(d.itemId!, d);
  return run.items.map((it) => {
    const d = latest.get(it.id);
    const row = (it.incoming ?? it.current) as { display?: string } | null;
    return {
      id: it.id,
      ordinal: it.ordinal,
      category: it.category,
      match: it.match,
      display: row?.display ?? "",
      current: it.currentRow
        ? {
            resourceType: it.currentRow.resourceType,
            fhirId: it.currentRow.fhirId,
            versionId: versionOf(it.currentRow.mapped),
          }
        : null,
      incoming: it.incomingRow?.mapped
        ? { resourceType: it.incomingRow.resourceType, resource: it.incomingRow.mapped as Json }
        : null,
      decision: d ? { action: d.action, editedResource: d.editedResource } : null,
    };
  });
}
