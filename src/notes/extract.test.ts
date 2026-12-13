import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildOutsideNote } from "@/notes/note";
import {
  EXTRACT_MESSAGES,
  commandOnPath,
  extractPdfText,
  parseTesseractTsv,
} from "@/notes/extract";

/** Uncompressed one-page PDF. Synthetic sentences only. */
function textLayerPdf(lines: string[]): Buffer {
  const escape = (line: string) =>
    line.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const commands = ["BT", "/F1 12 Tf", "72 720 Td", "16 TL"];
  for (const line of lines) commands.push(`(${escape(line)}) Tj`, "T*");
  commands.push("ET");
  const stream = commands.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const xref = [0];
  objects.forEach((obj, index) => {
    xref.push(body.length);
    body += `${index + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < xref.length; i++) body += `${String(xref[i]).padStart(10, "0")} 00000 n \n`;
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(body);
}

const SCANNED = join(process.cwd(), "fixtures/notes/synthetic-scanned-note.pdf");

describe("PDF text", () => {
  it("reads a text layer without calling Tesseract", async () => {
    const bytes = textLayerPdf([
      "Synthetic outside clinic note",
      "Chief Complaint",
      "Cough for three days.",
    ]);
    let spawned = false;
    const extracted = await extractPdfText(bytes, {
      command: async () => null,
      run: async () => {
        spawned = true;
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    expect(spawned).toBe(false);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    expect(extracted.pages).toEqual([
      expect.objectContaining({ method: "text", lowConfidence: false, confidence: null }),
    ]);
    expect(extracted.text).toContain("Chief Complaint");
    expect(extracted.text).toContain("Cough for three days.");
    const note = buildOutsideNote({
      filename: "clinic-note.pdf",
      uploadedAt: new Date("2026-12-13T00:00:00.000Z"),
      text: extracted.text,
    });
    expect(note.sections).toContain("Chief Complaint");
    expect(note.text).toContain("Cough for three days.");
  });

  it("names the missing program when a scan cannot be read locally", async () => {
    const bytes = readFileSync(SCANNED);
    const missingRaster = await extractPdfText(bytes, { command: async () => null });
    expect(missingRaster).toMatchObject({ ok: false, reason: "raster" });
    if (!missingRaster.ok) expect(missingRaster.message).toBe(EXTRACT_MESSAGES.raster);

    const missingOcr = await extractPdfText(bytes, {
      command: async (name) => (name === "pdftoppm" ? "/usr/bin/pdftoppm" : null),
    });
    expect(missingOcr).toMatchObject({ ok: false, reason: "tesseract" });
    if (!missingOcr.ok) expect(missingOcr.message).toContain("tesseract-ocr");
  });

  it("parses per-word Tesseract confidence and flags a low page", () => {
    const tsv = [
      "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
      "5\t1\t1\t1\t1\t1\t0\t0\t1\t1\t90\tChief",
      "5\t1\t1\t1\t1\t2\t0\t0\t1\t1\t80\tComplaint",
      "5\t1\t1\t1\t2\t1\t0\t0\t1\t1\t40\tCough",
    ].join("\n");
    const parsed = parseTesseractTsv(tsv);
    expect(parsed.text).toBe("Chief Complaint\nCough");
    expect(parsed.confidence).toBeCloseTo(70, 5);
  });

  it("OCRs the synthetic scanned fixture when Tesseract is installed", async () => {
    const ready = (await commandOnPath("tesseract")) && (await commandOnPath("pdftoppm"));
    if (!ready) {
      if (process.env.CI) throw new Error("CI needs tesseract-ocr and poppler-utils");
      return;
    }
    const extracted = await extractPdfText(readFileSync(SCANNED));
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    expect(extracted.pages[0]).toMatchObject({ method: "ocr", lowConfidence: false });
    expect(extracted.pages[0]?.confidence ?? 0).toBeGreaterThan(70);
    expect(extracted.text).toMatch(/Chief Complaint/i);
    expect(extracted.text).toMatch(/Cough for three days/i);
    expect(extracted.text).toMatch(/Assessment/i);
    const note = buildOutsideNote({
      filename: "synthetic-scanned-note.pdf",
      uploadedAt: new Date("2026-12-13T00:00:00.000Z"),
      text: extracted.text,
    });
    expect(note.text).toContain("Source: synthetic-scanned-note.pdf");
    expect(note.text).toMatch(/Cough for three days/i);
    expect(note.sections.map((section) => section.toLowerCase())).not.toContain("plan");
  });
});
