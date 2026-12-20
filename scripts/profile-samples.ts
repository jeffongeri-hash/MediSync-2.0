// Writes one small exported bundle per output profile, for the HL7 validator. No database.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalResource } from "@/canonical";
import { planTransfer, type ExportRow } from "@/export/transfer";
import { ATTACHMENT_URN_PREFIX } from "@/ingest/attachments";
import { createHash } from "node:crypto";

const note = Buffer.from("Synthetic progress note. No real patient.", "utf8");
const hash = createHash("sha256").update(note).digest("hex");
const source = { format: "FHIR_BUNDLE", sourceSystem: "sample", sha256: "abc" };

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

const rows = [
  row({
    resourceType: "Patient",
    id: "p-note",
    identifier: [{ system: "https://medisync.local/mrn", value: "p-note" }],
    name: [{ family: "ZZZnote", given: ["Pat"] }],
    gender: "unknown",
  }),
  row({
    resourceType: "DocumentReference",
    id: "note-1",
    status: "current",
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
          url: `${ATTACHMENT_URN_PREFIX}${hash}`,
        },
      },
    ],
  }),
].map((r) => r);

const out = process.argv[2] ?? "exports/profiles";
mkdirSync(out, { recursive: true });
for (const profile of ["us-core", "epic", "oracle"] as const) {
  const plan = planTransfer(rows, "2026-10-11T00:00:00.000Z", {
    profile,
    attachments: new Map([[hash, note]]),
  });
  if (!plan.bundleText || plan.blockers.length) throw new Error(`${profile}: ${plan.blockers.join("; ") || "no bundle"}`);
  const path = join(out, `${profile}.json`);
  writeFileSync(path, plan.bundleText);
  console.log(path);
}
