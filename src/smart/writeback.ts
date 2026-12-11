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
export function retarget(resource: Json, patientRef: string, keepId?: string): Json {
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
  const out = sanitizeCodings(walk(rest) as Json);
  return keepId ? { resourceType: resource.resourceType, id: keepId, ...out } : out;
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

/** Oracle Health requires `If-Match: W/"<version>"` on PUT. An ETag wins over a stored versionId. */
export function ifMatchHeader(etag: string | null | undefined, versionId: string | null | undefined): string | null {
  const raw = etag?.trim() || versionId?.trim() || "";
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
}): WritePackage {
  const patientRef = `Patient/${input.fhirPatientId}`;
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
              resource: retarget(body, patientRef, it.current!.fhirId),
            }
          : { request: { method: "POST", url: type }, resource: retarget(body, patientRef) },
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
