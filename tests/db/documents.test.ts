import { afterAll, describe, expect, it } from "vitest";
import { createDb } from "@/db";
import { ingestSource } from "@/ingest/ingest";
import { ATTACHMENT_URN_PREFIX } from "@/ingest/attachments";
import { runMapping } from "@/mapping/run";
import { attachmentAad, openText } from "@/security/crypt";
import { runTransfer } from "@/export/run";

const secret = "Synthetic progress note. No real patient.";
const pdf = Buffer.from("%PDF-1.1\n%synthetic\n%%EOF\n");

function bundle(id: string) {
  return Buffer.from(
    JSON.stringify({
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          resource: {
            resourceType: "Patient",
            id,
            identifier: [{ system: "https://example.org/test", value: id }],
            name: [{ family: "ZZZdoc", given: ["Pat"] }],
            gender: "unknown",
          },
        },
        {
          resource: {
            resourceType: "DocumentReference",
            id: `${id}-note`,
            status: "current",
            type: { coding: [{ system: "http://loinc.org", code: "11506-3" }] },
            category: [
              {
                coding: [
                  {
                    system: "http://hl7.org/fhir/us/core/CodeSystem/us-core-documentreference-category",
                    code: "clinical-note",
                  },
                ],
              },
            ],
            subject: { reference: `Patient/${id}` },
            date: "2024-03-01T12:00:00Z",
            author: [{ display: "Ada Ng" }],
            content: [
              {
                attachment: {
                  contentType: "text/plain",
                  title: "Progress note",
                  data: Buffer.from(secret).toString("base64"),
                },
              },
            ],
          },
        },
        {
          resource: {
            resourceType: "DiagnosticReport",
            id: `${id}-report`,
            status: "final",
            category: [{ coding: [{ code: "LAB" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "11502-2" }] },
            subject: { reference: `Patient/${id}` },
            presentedForm: [
              { contentType: "application/pdf", title: "Lab narrative", data: pdf.toString("base64") },
            ],
          },
        },
      ],
    }),
  );
}

describe.skipIf(!process.env.DATABASE_URL)("notes and documents (database)", () => {
  const db = createDb();
  const actor = "test:documents";
  afterAll(() => db.$disconnect());

  it("stores attachment bytes sealed, and each target profile round-trips them", async () => {
    const id = `p-${Date.now().toString(36)}`;
    const outcome = await ingestSource(
      db,
      {
        format: "FHIR_BUNDLE",
        sourceSystem: `upload-${id}`,
        filename: "notes.json",
        bytes: bundle(id),
        contentType: "application/fhir+json",
      },
      actor,
    );
    expect(outcome.canonicalCount).toBe(3);
    const stored = await db.canonicalResource.findMany({
      where: { sourceRecordId: outcome.sourceRecordId },
    });
    expect(JSON.stringify(stored.map((r) => r.resource))).not.toContain(secret);
    expect(JSON.stringify(stored.map((r) => r.resource))).toContain(ATTACHMENT_URN_PREFIX);
    const attachments = await db.attachment.findMany({
      where: { sourceRecordId: outcome.sourceRecordId },
    });
    expect(attachments).toHaveLength(2);
    const opened = attachments.map((a) =>
      Buffer.from(openText(a.bytes, attachmentAad(a.sha256)), "base64"),
    );
    expect(opened.map((b) => b.toString("utf8")).sort()).toEqual([pdf.toString("utf8"), secret].sort());

    await runMapping(db, { actor });
    const patient = await db.patient.findFirstOrThrow({
      where: { sourceSystem: `upload-${id}`, sourcePatientId: id },
    });
    for (const profile of ["us-core", "epic", "oracle"] as const) {
      const run = await runTransfer(db, {
        patientId: patient.id,
        actor,
        dryRun: true,
        target: "ehrb",
        targets: [
          {
            name: "ehrb",
            label: "EHR B",
            url: "http://127.0.0.1:4020/fhir",
            profile,
          },
        ],
        exportedAt: new Date("2026-12-09T00:00:00Z"),
      });
      expect(run.status).toBe("SUCCEEDED");
      expect(run.report).toContain("## Notes and documents");
      expect(run.report).toContain(profile === "epic" ? "converted" : "carried");
      if (profile === "epic") expect(run.report).toContain("Binary");
    }
  });
});
