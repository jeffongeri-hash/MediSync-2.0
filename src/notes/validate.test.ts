import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES } from "@/intake/validate";
import { PDF_ERRORS, looksLikePdf, previewPdf } from "@/notes/validate";

const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");

describe("PDF intake", () => {
  it("accepts a provider PDF and rejects the same cases as chart intake", () => {
    const ok = previewPdf({ filename: "clinic note.pdf", bytes: pdf, role: "PROVIDER" });
    expect(ok).toEqual({ ok: true, filename: "clinic note.pdf" });
    expect(previewPdf({ filename: "a.pdf", bytes: pdf, role: "ADMIN" }).ok).toBe(true);
    expect(previewPdf({ filename: "a.pdf", bytes: pdf, role: "VIEWER" })).toMatchObject({
      ok: false,
      reason: "role",
    });
    expect(
      previewPdf({ filename: "a.pdf", bytes: Buffer.alloc(0), role: "PROVIDER" }),
    ).toMatchObject({
      ok: false,
      reason: "empty",
    });
    expect(
      previewPdf({
        filename: "a.pdf",
        bytes: Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0x25),
        role: "PROVIDER",
      }),
    ).toMatchObject({ ok: false, reason: "size" });
    expect(previewPdf({ filename: "../a.pdf", bytes: pdf, role: "PROVIDER" })).toMatchObject({
      ok: true,
      filename: "a.pdf",
    });
    expect(previewPdf({ filename: "a?.pdf", bytes: pdf, role: "PROVIDER" })).toMatchObject({
      ok: false,
      reason: "name",
    });
    expect(previewPdf({ filename: "note.txt", bytes: pdf, role: "PROVIDER" })).toMatchObject({
      ok: false,
      reason: "pdf",
    });
    expect(
      previewPdf({ filename: "note.pdf", bytes: Buffer.from("not a pdf"), role: "PROVIDER" }),
    ).toMatchObject({ ok: false, reason: "pdf" });
    expect(looksLikePdf(Buffer.concat([Buffer.from("preamble\n"), pdf]))).toBe(true);
    expect(PDF_ERRORS.size).toMatch(/8 MB/);
    expect(PDF_ERRORS.role).toMatch(/provider/);
  });
});
