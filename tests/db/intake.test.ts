import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createDb } from "@/db";
import { acceptUpload, closeIssue, closeIssueAs, IssueActionError } from "@/intake/store";
import type { Access } from "@/security/access";
import { Role } from "@/security/roles";

const bundleFor = (id: string) =>
  Buffer.from(
    JSON.stringify({
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          resource: {
            resourceType: "Patient",
            id,
            name: [{ family: "ZZZupload", given: ["Pat"] }],
          },
        },
      ],
    }),
  );

describe.skipIf(!process.env.DATABASE_URL)("upload and review queue (database)", () => {
  const db = createDb();
  const actor = "test:intake";
  afterAll(() => db.$disconnect());

  it("refuses a file that does not parse and stores a valid bundle with an audit row", async () => {
    const before = await db.sourceRecord.count();
    const refused = await acceptUpload(db, {
      filename: "bad.json",
      format: "FHIR_BUNDLE",
      bytes: Buffer.from("{"),
      actor,
    });
    expect(refused).toEqual({ ok: false, reason: "json" });
    expect(await db.sourceRecord.count()).toBe(before);

    const bytes = bundleFor(`upload-${randomUUID()}`);
    const stored = await acceptUpload(db, {
      filename: "chart.json",
      format: "FHIR_BUNDLE",
      bytes,
      actor,
    });
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    expect(stored.created).toBe(true);
    expect(stored.patientsCreated).toBe(1);
    expect(stored.canonicalCount).toBe(1);

    const again = await acceptUpload(db, {
      filename: "chart.json",
      format: "FHIR_BUNDLE",
      bytes,
      actor,
    });
    expect(again).toMatchObject({
      ok: true,
      created: false,
      sourceRecordId: stored.sourceRecordId,
    });

    const audit = await db.auditLog.findMany({
      where: { entityId: stored.sourceRecordId },
    });
    expect(audit.some((row) => row.action === "CREATE" && row.entityType === "SourceRecord")).toBe(
      true,
    );
    const auditText = audit
      .map((row) => `${row.action} ${row.entityType} ${JSON.stringify(row.details)}`)
      .join("\n");
    expect(auditText).not.toContain("ZZZupload");

    const source = await db.sourceRecord.findUniqueOrThrow({
      where: { id: stored.sourceRecordId },
    });
    expect(source.sourceSystem.startsWith("upload-")).toBe(true);
    expect(source.filename).toBe("chart.json");
  });

  it("lets a provider close a review item and refuses a viewer", async () => {
    const bytes = bundleFor(`upload-${randomUUID()}`);
    const stored = await acceptUpload(db, {
      filename: "review.json",
      format: "FHIR_BUNDLE",
      bytes,
      actor,
    });
    if (!stored.ok) throw new Error(stored.reason);
    const source = await db.sourceRecord.findUniqueOrThrow({ where: { id: stored.sourceRecordId } });
    const issue = await db.mappingIssue.create({
      data: {
        sourceRecordId: source.id,
        severity: "WARNING",
        code: "unmapped_code",
        message: "SNOMED CT concept is not in the ICD-10-CM crosswalk",
        stage: "MAPPING",
      },
    });
    const viewer: Access = { actor: "test:viewer", role: Role.VIEWER, session: null };
    await expect(
      closeIssueAs(db, viewer, { issueId: issue.id, status: "RESOLVED" }),
    ).rejects.toThrow(/provider role/);
    expect((await db.mappingIssue.findUniqueOrThrow({ where: { id: issue.id } })).status).toBe(
      "OPEN",
    );

    const provider: Access = { actor, role: Role.PROVIDER, session: null };
    await closeIssueAs(db, provider, { issueId: issue.id, status: "IGNORED" });
    const closed = await db.mappingIssue.findUniqueOrThrow({ where: { id: issue.id } });
    expect(closed.status).toBe("IGNORED");
    expect(closed.resolvedBy).toBe(actor);
    const row = await db.auditLog.findFirstOrThrow({
      where: { entityType: "MappingIssue", entityId: issue.id, action: "UPDATE" },
    });
    expect(row.details).toEqual({ code: "unmapped_code", status: "IGNORED" });
    expect(JSON.stringify(row.details)).not.toContain("SNOMED");
    await expect(closeIssue(db, { issueId: issue.id, status: "RESOLVED", actor })).rejects.toThrow(
      IssueActionError,
    );
  });
});
