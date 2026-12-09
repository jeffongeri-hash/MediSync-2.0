// Stores an uploaded outside record and closes review-queue items. Pages check the role first; these functions
// do the write and the audit.
import type { Db } from "@/db";
import { recordAudit } from "@/audit";
import { ingestSource } from "@/ingest/ingest";
import { sha256 } from "@/ingest/source-summary";
import { previewUpload, type UploadError, type UploadFormat } from "@/intake/validate";
import { runMapping } from "@/mapping/run";
import { requireRole, type Access } from "@/security/access";
import { Role } from "@/security/roles";

const CONTENT_TYPE: Record<UploadFormat, string> = {
  FHIR_BUNDLE: "application/fhir+json",
  FHIR_NDJSON: "application/fhir+ndjson",
  CCDA: "application/xml",
};

export type AcceptResult =
  | { ok: false; reason: UploadError }
  | {
      ok: true;
      sourceRecordId: string;
      created: boolean;
      patientsCreated: number;
      canonicalCount: number;
    };

/** Validates, stores, and maps one upload. The same bytes are not stored twice. */
export async function acceptUpload(
  db: Db,
  input: { filename: string; format: UploadFormat; bytes: Buffer; actor: string },
): Promise<AcceptResult> {
  const preview = previewUpload(input);
  if (!preview.ok) return preview;
  const sourceSystem = `upload-${sha256(input.bytes).slice(0, 8)}`;
  const outcome = await ingestSource(
    db,
    {
      format: input.format,
      sourceSystem,
      filename: preview.preview.filename,
      bytes: input.bytes,
      contentType: CONTENT_TYPE[input.format],
      summary: { origin: "upload" },
    },
    input.actor,
  );
  if (outcome.parsed) await runMapping(db, { actor: input.actor });
  return {
    ok: true,
    sourceRecordId: outcome.sourceRecordId,
    created: outcome.created,
    patientsCreated: outcome.patientsCreated,
    canonicalCount: outcome.canonicalCount,
  };
}

export class IssueActionError extends Error {}

/** Marks one open review item resolved or ignored. A closed item stays closed. */
export async function closeIssue(
  db: Db,
  input: { issueId: string; status: "RESOLVED" | "IGNORED"; actor: string },
): Promise<void> {
  const row = await db.mappingIssue.findUnique({ where: { id: input.issueId } });
  if (!row) throw new IssueActionError("Unknown review item.");
  if (row.status !== "OPEN") throw new IssueActionError("This item is already closed.");
  await db.$transaction(async (tx) => {
    await tx.mappingIssue.update({
      where: { id: row.id },
      data: { status: input.status, resolvedBy: input.actor, resolvedAt: new Date() },
    });
    await recordAudit(tx, {
      actor: input.actor,
      action: "UPDATE",
      patientId: row.patientId,
      entityType: "MappingIssue",
      entityId: row.id,
      source: "review",
      details: { code: row.code, status: input.status },
    });
  });
}

/** Provider (or admin) only. Viewers can read the queue and cannot close items. */
export async function closeIssueAs(
  db: Db,
  access: Access | null,
  input: { issueId: string; status: "RESOLVED" | "IGNORED" },
): Promise<void> {
  const who = requireRole(access, Role.PROVIDER);
  await closeIssue(db, { ...input, actor: who.actor });
}
