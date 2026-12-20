import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CanonicalResource } from "@/canonical";
import { planTransfer, type ExportRow } from "@/export/transfer";
import { detachPayloads } from "@/ingest/attachments";
import { parseCcda } from "@/ingest/parse-ccda";

const source = { format: "CCDA", sourceSystem: "test", sha256: "wider" };

describe("wider C-CDA round trip", () => {
  const parsed = parseCcda(readFileSync(join(process.cwd(), "fixtures/ingest/ccda-wider.xml"), "utf8"));

  it("converts health concerns, social history, procedure acts, note activity, and note sections", () => {
    const types = parsed.resources.map((r) => `${r.resource.resourceType}/${r.resource.id}`);
    expect(types).toContain("Condition/hc-1");
    expect(types).toContain("Observation/soc-1");
    expect(types).toContain("Procedure/proc-act-1");
    expect(types).toContain("DocumentReference/note-act-1");
    const notes = parsed.resources.filter((r) => r.resource.resourceType === "DocumentReference");
    const codes = notes.map((n) => {
      const type = n.resource.type as { coding?: { code?: string }[] };
      return type.coding?.[0]?.code;
    });
    expect(codes).toEqual(expect.arrayContaining(["11506-3", "18842-5", "34117-2", "11488-4", "34133-9"]));
    expect(parsed.issues.filter((i) => i.severity === "ERROR")).toEqual([]);
  });

  it("exports the note for each target profile with its bytes carried or converted", () => {
    const bytes = new Map<string, Buffer>();
    const rows: ExportRow[] = parsed.resources.map((r) => {
      const resource = structuredClone(r.resource) as CanonicalResource;
      for (const held of detachPayloads(resource).held) bytes.set(held.sha256, held.bytes);
      return {
        rowId: resource.id,
        resourceType: resource.resourceType,
        fhirId: resource.id,
        resource,
        mapped: resource,
        source,
        duplicates: [],
      };
    });
    for (const profile of ["us-core", "epic", "oracle"] as const) {
      const plan = planTransfer(rows, "2026-10-11T00:00:00.000Z", { profile, attachments: bytes });
      expect(plan.blockers, profile).toEqual([]);
      const note = plan.documents.find((d) => d.fhirId === "note-act-1");
      expect(note?.disposition, profile).toBe(profile === "epic" ? "converted" : "carried");
      const text = plan.bundleText ?? "";
      expect(text).toContain(Buffer.from("Synthetic note activity. Walking independently.", "utf8").toString("base64"));
    }
  });
});
