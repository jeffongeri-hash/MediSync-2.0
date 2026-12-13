// Dry-run write-back (Phase 5): what accepted or edited reconcile lines WOULD write to the launching EHR, checked
// against its CapabilityStatement. Pure; the package is shown and downloadable, never sent anywhere.
import type { Db } from "@/db";
import { decideWrite } from "@/ehr/decide";
import { oracleAllergyUpdate } from "@/ehr/oracle-allergy";
import { GENERIC, profileForIss, type VendorId } from "@/ehr/profile";
import {
  asTypeRef,
  ifMatchHeader,
  mergeForUpdate,
  retarget,
  sanitizeCodings,
  type ChartContext,
  type Json,
} from "@/ehr/shape";
import type { CapabilitySummary } from "@/smart/capability";

export { asTypeRef, ifMatchHeader, mergeForUpdate, retarget, sanitizeCodings, type ChartContext, type Json };
export { oracleAllergyUpdate };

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
  /** Profile chosen from the launch iss. Null when the caller did not pass one. */
  vendor: VendorId | null;
  candidates: WriteCandidate[];
  /** Only the "fhir" candidates, as the transaction a real write-back would send. */
  bundle: {
    resourceType: "Bundle";
    type: "transaction";
    entry: { request: { method: "POST" | "PUT"; url: string }; resource: Json }[];
  };
};

export function buildWritePackage(input: {
  runId: string;
  items: WriteItem[];
  capability: CapabilitySummary | null;
  fhirPatientId: string;
  now: Date;
  /** Launch iss. Omitted, the package follows the CapabilityStatement only (the previous behavior). */
  iss?: string;
  allowContractedWrites?: boolean;
  encounter?: string | null;
  practitioner?: string | null;
}): WritePackage {
  const patientRef = `Patient/${input.fhirPatientId}`;
  const profile = input.iss ? profileForIss(input.iss) : GENERIC;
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
    const decision = decideWrite({
      profile,
      capability: input.capability,
      resourceType: type,
      interaction,
      resource: body,
      patientRef,
      keepId: update ? it.current!.fhirId : undefined,
      allowContractedWrites: input.allowContractedWrites,
      chart,
    });
    candidates.push({
      ...base(it, d.action),
      interaction,
      resourceType: type,
      path: decision.path,
      reason: decision.reason,
    });
    if (decision.path === "fhir" && decision.resource)
      entry.push(
        update
          ? {
              request: { method: "PUT", url: `${type}/${it.current!.fhirId}` },
              resource: decision.resource,
            }
          : { request: { method: "POST", url: type }, resource: decision.resource },
      );
  }
  return {
    dryRun: true,
    runId: input.runId,
    generatedAt: input.now.toISOString(),
    capabilityFrom: input.capability?.iss ?? null,
    vendor: input.iss ? profile.id : null,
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
