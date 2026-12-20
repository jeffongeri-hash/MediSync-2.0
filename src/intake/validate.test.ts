import { describe, expect, it } from "vitest";
import { previewUpload, safeFilename, UPLOAD_ERRORS } from "@/intake/validate";

const bundle = (resource: object) =>
  Buffer.from(
    JSON.stringify({ resourceType: "Bundle", type: "collection", entry: [{ resource }] }),
  );

const patient = {
  resourceType: "Patient",
  id: "upload-patient-1",
  name: [{ family: "ZZZupload", given: ["Pat"] }],
};

describe("upload preview", () => {
  it("accepts a FHIR bundle, NDJSON, and rejects files that are not stored", () => {
    const ok = previewUpload({
      filename: "chart.json",
      format: "FHIR_BUNDLE",
      bytes: bundle(patient),
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.preview.resourceCount).toBe(1);

    const ndjson = previewUpload({
      filename: "Patient.ndjson",
      format: "FHIR_NDJSON",
      bytes: Buffer.from(`${JSON.stringify(patient)}\n`),
    });
    expect(ndjson.ok).toBe(true);

    expect(
      previewUpload({ filename: "x.json", format: "FHIR_BUNDLE", bytes: Buffer.from("") }),
    ).toMatchObject({
      ok: false,
      reason: "empty",
    });
    expect(
      previewUpload({ filename: "x.json", format: "FHIR_BUNDLE", bytes: Buffer.from("{") }),
    ).toMatchObject({
      ok: false,
      reason: "json",
    });
    expect(
      previewUpload({
        filename: "x.json",
        format: "FHIR_BUNDLE",
        bytes: Buffer.from('{"resourceType":"Patient"}'),
      }),
    ).toMatchObject({ ok: false, reason: "bundle" });
    expect(
      previewUpload({ filename: "x.ndjson", format: "FHIR_NDJSON", bytes: Buffer.from("\n\n") }),
    ).toMatchObject({
      ok: false,
      reason: "ndjson",
    });
    expect(
      previewUpload({ filename: "note.xml", format: "CCDA", bytes: Buffer.from("not xml") }),
    ).toMatchObject({
      ok: false,
      reason: "ccda",
    });
    const nested = previewUpload({
      filename: "../x.json",
      format: "FHIR_BUNDLE",
      bytes: bundle(patient),
    });
    expect(nested.ok).toBe(true);
    if (nested.ok) expect(nested.preview.filename).toBe("x.json");
    expect(
      previewUpload({ filename: "..", format: "FHIR_BUNDLE", bytes: bundle(patient) }),
    ).toMatchObject({ ok: false, reason: "name" });
    expect(
      previewUpload({
        filename: "x.json",
        format: "FHIR_BUNDLE",
        bytes: Buffer.concat([bundle(patient), Buffer.from([0])]),
      }),
    ).toMatchObject({ ok: false, reason: "binary" });
    expect(UPLOAD_ERRORS.json).toMatch(/valid JSON/);
  });

  it("keeps a plain file name and drops a path", () => {
    expect(safeFilename("C:\\fakepath\\chart.json")).toBe("chart.json");
    expect(safeFilename("a/b/note.xml")).toBe("note.xml");
    expect(safeFilename("")).toBeNull();
  });
});
