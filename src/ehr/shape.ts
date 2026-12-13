// Shared FHIR write shaping. Epic and Oracle Health package builds and updates call these directly so
// the sandbox flows stay byte-for-byte with the previous writeback helpers.
export type Json = Record<string, unknown>;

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

const SNOMED = "http://snomed.info/sct";

function snomedSystem(system: string): boolean {
  return (
    system === SNOMED ||
    system.endsWith("snomed.info/sct") ||
    system === "urn:oid:2.16.840.1.113883.6.96"
  );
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

/**
 * The resource as it would be written for the launched patient: no id or meta (the server assigns them), every
 * patient reference pointed at the launched patient (relative or absolute), and every other reference reduced to
 * its display. The outside chart's encounters, practitioners, and medications do not exist on the target server.
 * A contained reference (`#id`) stays, because it points inside this resource.
 */
export function retarget(resource: Json, patientRef: string, keepId?: string, chart?: ChartContext): Json {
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
 * Medications are documented on the launch encounter, requested by the logged-in practitioner.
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
  if (resource.resourceType !== "MedicationRequest" && resource.resourceType !== "MedicationStatement")
    return resource;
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
  const reportedRef = reported && typeof reported === "object" ? (reported as Json).reference : undefined;
  if (typeof reportedRef !== "string" || !reportedRef.trim()) delete resource.reportedReference;
  if (typeof resource.reportedBoolean !== "boolean") resource.reportedBoolean = true;
  fillDose(resource);
  return resource;
}

function fillDose(resource: Json): void {
  if (!Array.isArray(resource.dosageInstruction)) return;
  for (const dose of resource.dosageInstruction) {
    if (typeof dose !== "object" || dose === null) continue;
    const rates = (dose as Json).doseAndRate;
    if (!Array.isArray(rates)) continue;
    for (const rate of rates) {
      if (typeof rate !== "object" || rate === null) continue;
      const quantity = (rate as Json).doseQuantity;
      if (typeof quantity !== "object" || quantity === null) continue;
      const qty = quantity as Json;
      if (typeof qty.value !== "number" || typeof qty.system === "string") continue;
      qty.system = "http://unitsofmeasure.org";
      if (typeof qty.unit === "string" && typeof qty.code !== "string") qty.code = qty.unit;
    }
  }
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
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Json).reference !== "string"
  );
}

function hasReference(value: unknown): boolean {
  return (
    typeof value === "object" && value !== null && typeof (value as Json).reference === "string"
  );
}

/**
 * `If-Match: W/"<version>"` for a FHIR update. `meta.versionId` wins. Oracle's API gateway ETag is a
 * hash of the representation and is rejected with HTTP 400; the version id is the precondition that works.
 * The ETag is used only when the resource has no versionId.
 */
export function ifMatchHeader(
  etag: string | null | undefined,
  versionId: string | null | undefined,
): string | null {
  const raw = versionId?.trim() || etag?.trim() || "";
  if (!raw) return null;
  if (raw.startsWith("W/")) return raw;
  const quoted = raw.startsWith('"') ? raw : `"${raw.replaceAll('"', "")}"`;
  return `W/${quoted}`;
}

/** Epic, generic, and non-allergy Oracle updates: overlay the accepted fields and drop text-as-SNOMED. */
export function mergeUpdate(current: Json, incoming: Json): Json {
  return sanitizeCodings(mergeForUpdate(current, incoming));
}
