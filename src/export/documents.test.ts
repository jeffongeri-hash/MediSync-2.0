import { describe, expect, it } from "vitest";
import type { CanonicalResource } from "@/canonical";
import { planTransfer, type ExportRow } from "@/export/transfer";
import { ATTACHMENT_URN_PREFIX } from "@/ingest/attachments";
import { createHash } from "node:crypto";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const NOTE = Buffer.from("Synthetic progress note. No real patient.", "utf8");
const PDF = Buffer.from("%PDF-1.1\n%synthetic\n%%EOF\n", "utf8");
const noteHash = sha(NOTE);
const pdfHash = sha(PDF);

const source = { format: "FHIR_BUNDLE", sourceSystem: "test", sha256: "abc" };

function row(resource: CanonicalResource): ExportRow {
  return {
    rowId: resource.id,
    resourceType: resource.resourceType,
    fhirId: resource.id,
    resource,
    mapped: resource,
    source,
    duplicates: [],
  };
}

const patient = {
  resourceType: "Patient" as const,
  id: "p-note",
  identifier: [{ system: "https://example.org/test", value: "p-note" }],
  name: [{ family: "ZZZnote", given: ["Pat"] }],
  gender: "unknown" as const,
};
const note = {
  resourceType: "DocumentReference" as const,
  id: "note-1",
  status: "current" as const,
  type: { coding: [{ system: "http://loinc.org", code: "11506-3", display: "Progress note" }] },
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
  subject: { reference: "Patient/p-note" },
  date: "2024-03-01T12:00:00Z",
  author: [{ display: "Ada Ng" }],
  content: [
    {
      attachment: {
        contentType: "text/plain",
        title: "Progress note",
        url: `${ATTACHMENT_URN_PREFIX}${noteHash}`,
      },
    },
  ],
};
const report = {
  resourceType: "DiagnosticReport" as const,
  id: "rep-1",
  status: "final" as const,
  category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0074", code: "LAB" }] }],
  code: { coding: [{ system: "http://loinc.org", code: "11502-2", display: "Laboratory report" }] },
  subject: { reference: "Patient/p-note" },
  presentedForm: [
    {
      contentType: "application/pdf",
      title: "Lab narrative",
      url: `${ATTACHMENT_URN_PREFIX}${pdfHash}`,
    },
  ],
};

const rows = [patient, note, report].map(row);
const bytes = new Map<string, Buffer>([
  [noteHash, NOTE],
  [pdfHash, PDF],
]);
const AT = "2026-12-09T00:00:00.000Z";

function bundleOf(profile: "us-core" | "epic" | "oracle") {
  return planTransfer(rows, AT, { profile, attachments: bytes });
}

describe("note and document export profiles", () => {
  it("carries bytes inline for US Core and Oracle Health", () => {
    for (const profile of ["us-core", "oracle"] as const) {
      const plan = bundleOf(profile);
      expect(plan.blockers).toEqual([]);
      expect(plan.documents.map((d) => d.disposition)).toEqual(["carried", "carried"]);
      const text = plan.bundleText ?? "";
      expect(text).toContain(NOTE.toString("base64"));
      expect(text).toContain(PDF.toString("base64"));
      expect(text).not.toContain(ATTACHMENT_URN_PREFIX);
      expect(plan.targetProfile).toBe(profile === "us-core" ? "us-core@6.1.0" : "oracle-r4");
    }
  });

  it("converts Epic documents to Binary resources", () => {
    const plan = bundleOf("epic");
    expect(plan.documents.every((d) => d.disposition === "converted")).toBe(true);
    const resources = plan.bundle?.entry.map((e) => e.resource) ?? [];
    const binaries = resources.filter((r) => r.resourceType === "Binary");
    expect(binaries).toHaveLength(2);
    expect(binaries.map((b) => b.data).sort()).toEqual(
      [NOTE.toString("base64"), PDF.toString("base64")].sort(),
    );
    const doc = resources.find((r) => r.resourceType === "DocumentReference");
    const content = (doc?.content as { attachment: { url?: string; data?: string } }[])[0];
    expect(content?.attachment.data).toBeUndefined();
    expect(content?.attachment.url).toMatch(/^urn:uuid:/);
    expect(plan.bundleText).not.toContain(ATTACHMENT_URN_PREFIX);
  });

  it("reports a lost attachment when the bytes were not stored", () => {
    const plan = planTransfer(rows, AT, { profile: "us-core", attachments: new Map() });
    expect(plan.documents.every((d) => d.disposition === "lost")).toBe(true);
    expect(plan.bundleText).toContain(ATTACHMENT_URN_PREFIX);
  });
});
