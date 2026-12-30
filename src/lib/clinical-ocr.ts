// Local OCR and text extraction for scanned PDFs, images, and clinical notes.
// Extracts structured clinical items with page & line-level provenance for click-to-verify highlighting.
import { spawn } from "node:child_process";
import { access, constants, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  extractDrugAndDose,
  type ClinicalCategory,
  type ClinicalSourceItem,
  type OcrDocument,
  type OcrPage,
} from "./clinical-chart";

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

async function commandOnPath(name: string): Promise<string | null> {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!dir) continue;
    const full = join(dir, name);
    try {
      await access(full, constants.X_OK);
      return full;
    } catch {
      // continue searching PATH
    }
  }
  return null;
}

function runCommand(
  command: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number },
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: opts.cwd });
    const out: Buffer[] = [];
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${command} timed out`));
    }, opts.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      err = (err + chunk.toString("utf8")).slice(0, 600);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString("utf8"), stderr: err });
    });
  });
}

function isUnknownSectionHeader(line: string): boolean {
  const t = line.trim();
  if (!t || /^[-•*\d]/.test(t) || t.includes(":")) return false;
  const letters = t.replace(/[^A-Za-z]/g, "");
  if (letters.length < 4 || letters !== letters.toUpperCase()) return false;
  // Document titles / letterheads are not section headers.
  if (/(FAX|DISCHARGE SUMMARY|MEDICAL CENTER|HOSPITAL|CLINIC ASSOCIATES|ASSOCIATES|PAGE\b)/.test(t.toUpperCase())) return false;
  return t.split(/\s+/).length <= 6;
}

function detectSection(line: string): { section: string; category: ClinicalCategory } | null {
  const upper = line.trim().toUpperCase();
  if (!upper || upper.startsWith("-") || upper.startsWith("•")) return null;
  if (/(MEDICATION|DISCHARGE MEDS|HOME MEDS|PRESCRIPTION|RX\b)/.test(upper)) {
    return { section: "Medications", category: "medication" };
  }
  if (/(DIAGNOS|PROBLEM|ASSESSMENT|PAST MEDICAL HISTORY|PMH)/.test(upper)) {
    return { section: "Problems", category: "problem" };
  }
  if (/(ALLERG|ADVERSE REACTION)/.test(upper)) {
    return { section: "Allergies", category: "allergy" };
  }
  if (/(LAB|VITAL|RESULT|CHEMISTRY|CBC|BMP)/.test(upper)) {
    return { section: "Labs", category: "lab" };
  }
  if (/(PLAN|FOLLOW-UP|FOLLOW UP|INSTRUCTIONS|SUMMARY)/.test(upper)) {
    return { section: "Plan", category: "document" };
  }
  // Other all-caps section headers (e.g. "RECENT CLINIC NOTE", "SURGICAL HISTORY") end the
  // previous section so their lines are not mislabeled as medications/problems/labs.
  if (isUnknownSectionHeader(line)) {
    const surgical = /(SURG|PROCEDURE|OPERATIVE|HISTORY)/.test(upper);
    return { section: surgical ? "History & procedures" : "Notes", category: "document" };
  }
  return null;
}

function shortLabel(text: string, max = 26): string {
  const clean = text.replace(/^[-•*\d.\s]+/, "").trim();
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean;
}

/**
 * Parses extracted OCR pages into structured clinical items with page & line provenance.
 */
export function parseOcrClinicalItems(
  pages: readonly OcrPage[],
  filename: string,
): ClinicalSourceItem[] {
  const items: ClinicalSourceItem[] = [];
  const counts: Record<ClinicalCategory, number> = {
    problem: 0,
    medication: 0,
    allergy: 0,
    lab: 0,
    document: 0,
  };

  let currentSection = "Document";
  let currentCategory: ClinicalCategory = "document";

  for (const page of pages) {
    for (let idx = 0; idx < page.lines.length; idx++) {
      const rawLine = page.lines[idx] ?? "";
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      const sec = detectSection(trimmed);
      if (sec) {
        currentSection = sec.section;
        currentCategory = sec.category;
        continue;
      }

      const isBullet = /^[-•*]\s+/.test(trimmed) || /^\d+[.)]\s+/.test(trimmed);
      if (!isBullet) continue;
      // Plan/instruction bullets stay unextracted; note/history sections are extracted as documents.
      if (currentCategory === "document" && (currentSection === "Plan" || currentSection === "Document")) continue;

      const cleanText = trimmed.replace(/^([-•*]|\d+[.)])\s+/, "").trim();
      if (cleanText.length < 3) continue;

      const lineNum = idx + 1;
      const contextStart = Math.max(0, idx - 1);
      const contextEnd = Math.min(page.lines.length, idx + 2);
      const snippet = page.lines
        .slice(contextStart, contextEnd)
        .map((l, offset) => `L${contextStart + offset + 1}: ${l}`)
        .join("\n");

      counts[currentCategory] += 1;
      const id = `ocr-${currentCategory}-${counts[currentCategory]}`;

      if (currentCategory === "medication") {
        const parsed = extractDrugAndDose(cleanText);
        items.push({
          id,
          citationLabel: `PDF p.${page.page} §${currentSection}: ${shortLabel(parsed.drugName ? `${parsed.drugName} ${parsed.doseText ?? ""}`.trim() : cleanText, 24)}`,
          category: "medication",
          source: "ocr",
          title: cleanText,
          drugName: parsed.drugName,
          doseMg: parsed.doseMg,
          doseText: parsed.doseText,
          status: "active",
          provenance: {
            kind: "ocr",
            filename,
            page: page.page,
            lineStart: lineNum,
            lineEnd: lineNum,
            section: currentSection,
            snippet,
          },
        });
      } else if (currentCategory === "lab") {
        const parts = cleanText.split(":");
        const title = (parts[0] ?? cleanText).trim();
        const valueText = parts.slice(1).join(":").trim() || undefined;
        items.push({
          id,
          citationLabel: `PDF p.${page.page} §${currentSection}: ${shortLabel(title, 22)}`,
          category: "lab",
          source: "ocr",
          title,
          valueText,
          status: "final",
          provenance: {
            kind: "ocr",
            filename,
            page: page.page,
            lineStart: lineNum,
            lineEnd: lineNum,
            section: currentSection,
            snippet,
          },
        });
      } else {
        items.push({
          id,
          citationLabel: `PDF p.${page.page} §${currentSection}: ${shortLabel(cleanText, 22)}`,
          category: currentCategory,
          source: "ocr",
          title: cleanText,
          status: "active",
          provenance: {
            kind: "ocr",
            filename,
            page: page.page,
            lineStart: lineNum,
            lineEnd: lineNum,
            section: currentSection,
            snippet,
          },
        });
      }
    }
  }

  return items;
}

export function buildOcrDocumentFromText(
  text: string,
  filename: string,
  method: OcrDocument["method"] = "text",
): OcrDocument {
  const rawPages = text
    .split("\f")
    .map((p) => p.replace(/\r\n/g, "\n").trimEnd())
    .filter((p) => p.trim().length > 0);
  const pages: OcrPage[] = (rawPages.length > 0 ? rawPages : [text]).map((pText, i) => ({
    page: i + 1,
    method,
    text: pText,
    lines: pText.split("\n"),
    confidence: method === "ocr" ? 92 : 100,
  }));
  const extractedItems = parseOcrClinicalItems(pages, filename);
  return {
    id: `ocr-doc-${Date.now()}`,
    filename,
    method,
    pages,
    fullText: pages.map((p) => p.text).join("\n\n--- Page Break ---\n\n"),
    extractedItems,
    extractedAt: new Date().toISOString(),
  };
}

/**
 * Extracts text from an uploaded PDF, image, or plain-text clinical document using local tools
 * (pdftotext, pdftoppm + tesseract when available) without sending data to any external OCR cloud.
 */
export async function extractUploadedDocument(
  buffer: Buffer,
  filename: string,
  contentType: string,
): Promise<{ ok: true; document: OcrDocument } | { ok: false; error: string }> {
  if (buffer.byteLength === 0) {
    return { ok: false, error: "Uploaded file is empty." };
  }
  if (buffer.byteLength > MAX_UPLOAD_BYTES) {
    return { ok: false, error: "File exceeds the 8 MB upload limit." };
  }

  const lowerName = filename.toLowerCase();
  const isPdf =
    contentType.includes("pdf") ||
    lowerName.endsWith(".pdf") ||
    buffer.subarray(0, 5).toString("ascii") === "%PDF-";
  const isImage =
    contentType.startsWith("image/") ||
    /\.(png|jpe?g|tiff?|bmp|webp)$/.test(lowerName);

  if (!isPdf && !isImage) {
    const text = buffer.toString("utf8");
    if (!text.trim()) {
      return { ok: false, error: "No readable clinical text found in this file." };
    }
    return { ok: true, document: buildOcrDocumentFromText(text, filename, "text") };
  }

  const workDir = await mkdtemp(join(tmpdir(), "medisync-ocr-"));
  try {
    if (isPdf) {
      const pdfPath = join(workDir, "upload.pdf");
      await writeFile(pdfPath, buffer);
      const pdftotext = await commandOnPath("pdftotext");
      if (pdftotext) {
        const res = await runCommand(pdftotext, ["-layout", pdfPath, "-"], {
          cwd: workDir,
          timeoutMs: 20_000,
        });
        if (res.code === 0 && res.stdout.replace(/\s+/g, "").length >= 15) {
          return {
            ok: true,
            document: buildOcrDocumentFromText(res.stdout, filename, "pdf-text"),
          };
        }
      }

      // Scanned PDF with no text layer: try pdftoppm + tesseract
      const pdftoppm = await commandOnPath("pdftoppm");
      const tesseract = await commandOnPath("tesseract");
      if (pdftoppm && tesseract) {
        await runCommand(pdftoppm, ["-png", "-r", "200", "-l", "5", pdfPath, "page"], {
          cwd: workDir,
          timeoutMs: 30_000,
        });
        const files = (await readdir(workDir))
          .filter((f) => f.startsWith("page-") && f.endsWith(".png"))
          .sort();
        const pageTexts: string[] = [];
        for (const f of files) {
          const ocr = await runCommand(tesseract, [join(workDir, f), "stdout", "--psm", "6"], {
            cwd: workDir,
            timeoutMs: 30_000,
          });
          if (ocr.code === 0 && ocr.stdout.trim()) pageTexts.push(ocr.stdout);
        }
        if (pageTexts.length > 0) {
          return {
            ok: true,
            document: buildOcrDocumentFromText(pageTexts.join("\f"), filename, "ocr"),
          };
        }
      }

      return {
        ok: false,
        error:
          "This PDF has no embedded text layer and local Tesseract OCR is not installed on this server. Upload a text-layer PDF, clinical .txt note, or use the Sample Scanned Discharge Summary.",
      };
    }

    // Image upload
    const tesseract = await commandOnPath("tesseract");
    if (!tesseract) {
      return {
        ok: false,
        error:
          "Local Tesseract OCR is not installed for image files on this server. Upload a PDF or .txt clinical note, or load the Sample Scanned Discharge Summary.",
      };
    }
    const imgPath = join(workDir, "scan.img");
    await writeFile(imgPath, buffer);
    const ocr = await runCommand(tesseract, [imgPath, "stdout", "--psm", "6"], {
      cwd: workDir,
      timeoutMs: 30_000,
    });
    if (ocr.code !== 0 || !ocr.stdout.trim()) {
      return { ok: false, error: "OCR could not extract readable text from this image." };
    }
    return {
      ok: true,
      document: buildOcrDocumentFromText(ocr.stdout, filename, "ocr"),
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
