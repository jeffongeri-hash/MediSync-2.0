// Loads a patient's reconcile rows: the Bundle primaries (current chart) and the outside record (incoming), mapped.
import type { Db } from "@/db";
import type { Prisma } from "@/generated/prisma/client";
import { RECONCILE_TYPES, type ReconcileType, type SourceRow } from "@/reconcile/rows";

/**
 * SMART launch: the current chart is the EHR read at launch. The incoming chart is another stored patient:
 * their C-CDA when they have one (Synthea, or a C-CDA upload), otherwise the primary FHIR rows from an EHR
 * launch or a FHIR upload.
 */
export type RowScope = { currentSourceRecordId: string; incomingPatientId: string };

export async function loadSourceRows(db: Db, patientId: string, scope?: RowScope): Promise<SourceRow[]> {
  if (!scope) return queryRows(db, { patientId, sourceRecord: { format: { in: ["FHIR_BUNDLE", "CCDA"] } } });
  const current = await queryRows(db, {
    patientId,
    sourceRecordId: scope.currentSourceRecordId,
    sourceRecord: { format: "FHIR_BUNDLE" },
  });
  const ccda = await db.sourceRecord.count({
    where: { patientId: scope.incomingPatientId, format: "CCDA" },
  });
  const incoming = ccda
    ? await queryRows(db, { patientId: scope.incomingPatientId, sourceRecord: { format: "CCDA" } })
    : await queryRows(db, {
        patientId: scope.incomingPatientId,
        duplicateOfId: null,
        sourceRecord: { format: { in: ["FHIR_BUNDLE", "FHIR_NDJSON"] } },
      });
  // One record is the whole current chart, so its rows are primaries whatever earlier launches they duplicate.
  // Incoming FHIR rows drop their own dedupe links so they cannot point at the other chart's canonical ids.
  return [
    ...current.map((r) => ({ ...r, side: "current" as const, duplicateOfId: null })),
    ...incoming.map((r) => ({
      ...r,
      side: "incoming" as const,
      duplicateOfId: r.format === "CCDA" ? r.duplicateOfId : null,
    })),
  ];
}

async function queryRows(db: Db, where: Prisma.CanonicalResourceWhereInput): Promise<SourceRow[]> {
  const rows = await db.canonicalResource.findMany({
    where: {
      ...where,
      resourceType: { in: [...RECONCILE_TYPES] },
      mapped: { not: { equals: null } },
    },
    orderBy: [{ resourceType: "asc" }, { fhirId: "asc" }, { id: "asc" }],
    select: {
      id: true,
      resourceType: true,
      duplicateOfId: true,
      codeSystem: true,
      code: true,
      mapped: true,
      sourceRecord: { select: { format: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    resourceType: r.resourceType as ReconcileType,
    format: r.sourceRecord.format,
    duplicateOfId: r.duplicateOfId,
    codeSystem: r.codeSystem,
    code: r.code,
    resource: r.mapped as Record<string, unknown>,
  }));
}

/** The latest encounter date in the patient's Bundle, which anchors the default cutoff. */
export async function lastEncounter(db: Db, patientId: string): Promise<Date | null> {
  const r = await db.canonicalResource.aggregate({
    where: {
      patientId,
      resourceType: "Encounter",
      duplicateOfId: null,
      sourceRecord: { format: "FHIR_BUNDLE" },
    },
    _max: { sourceDate: true },
  });
  return r._max.sourceDate;
}
