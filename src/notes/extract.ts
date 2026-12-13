// Local read of a PDF. The text layer (pdftotext when it is installed, otherwise PDF.js) is used
// when a page has one. A page without one is rasterized with pdftoppm and read with Tesseract.
// Neither step leaves the machine. There is no cloud OCR and no model call.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { access, constants } from "node:fs/promises";

export const LOW_CONFIDENCE = 70;
/** Below this many letters or digits, a page is treated as a scan. */
export const MIN_TEXT_CHARS = 15;
export const MAX_PDF_PAGES = 25;

export const EXTRACT_MESSAGES = {
  pdf: "This PDF could not be read.",
  pages: `This PDF has more than ${MAX_PDF_PAGES} pages. Split it and upload the note pages.`,
  raster:
    "This PDF has pages with no text layer, and poppler-utils (pdftoppm) is not installed, so those pages cannot be read on this server.",
  tesseract:
    "This PDF has pages with no text layer, and Tesseract is not installed. Install tesseract-ocr (and poppler-utils) on the server. The scan was not sent to a cloud service.",
} as const;

export type PageExtract = {
  page: number;
  method: "text" | "ocr";
  text: string;
  confidence: number | null;
  lowConfidence: boolean;
  chars: number;
};

export type ExtractResult =
  | { ok: true; pages: PageExtract[]; text: string }
  | { ok: false; reason: keyof typeof EXTRACT_MESSAGES; message: string };

export type CommandRunner = (
  command: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number },
) => Promise<{ code: number; stdout: string; stderr: string }>;

const letterCount = (text: string) => (text.match(/[A-Za-z0-9]/g) ?? []).length;

export async function commandOnPath(name: string): Promise<string | null> {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!dir) continue;
    const full = join(dir, name);
    try {
      await access(full, constants.X_OK);
      return full;
    } catch {
      // next directory
    }
  }
  return null;
}

export function runCommand(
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
      reject(new Error("timeout"));
    }, opts.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      err = (err + chunk.toString("utf8")).slice(0, 500);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString("utf8"), stderr: err });
    });
  });
}

/** Mean word confidence and the words, in reading order, from Tesseract's TSV. */
export function parseTesseractTsv(tsv: string): { text: string; confidence: number | null } {
  const rows = tsv.split(/\n/).slice(1);
  const words: { line: string; text: string; conf: number }[] = [];
  for (const row of rows) {
    if (!row.trim()) continue;
    const cols = row.split("\t");
    if (cols.length < 12) continue;
    const wordNum = Number(cols[5]);
    const conf = Number(cols[10]);
    const text = cols[11] ?? "";
    if (!(wordNum > 0) || !text.trim() || !(conf >= 0)) continue;
    words.push({ line: `${cols[2]}:${cols[3]}:${cols[4]}`, text: text.trim(), conf });
  }
  if (words.length === 0) return { text: "", confidence: null };
  const confidence = words.reduce((sum, word) => sum + word.conf, 0) / words.length;
  const lines: string[] = [];
  let current = "";
  let key = "";
  for (const word of words) {
    if (word.line !== key) {
      if (current) lines.push(current);
      current = word.text;
      key = word.line;
    } else {
      current = `${current} ${word.text}`;
    }
  }
  if (current) lines.push(current);
  return { text: lines.join("\n"), confidence };
}

type PdfItem = { str?: string; hasEOL?: boolean };

function joinItems(items: PdfItem[]): string {
  let out = "";
  for (const item of items) {
    if (!item.str) continue;
    out += item.str;
    if (item.hasEOL) out += "\n";
  }
  return out.replace(/[ \t]+\n/g, "\n").trim();
}

const nodeRequire = createRequire(join(process.cwd(), "package.json"));

function standardFontDataUrl(): string | undefined {
  try {
    const root = dirname(nodeRequire.resolve("pdfjs-dist/package.json"));
    return pathToFileURL(join(root, "standard_fonts") + "/").href;
  } catch {
    return undefined;
  }
}

async function textLayer(bytes: Buffer): Promise<{ ok: true; pages: string[] } | { ok: false }> {
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const fonts = standardFontDataUrl();
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(bytes),
      isEvalSupported: false,
      disableFontFace: true,
      ...(fonts ? { standardFontDataUrl: fonts } : {}),
    }).promise;
    const pages: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      pages.push(joinItems(content.items as PdfItem[]));
    }
    await doc.destroy();
    return { ok: true, pages };
  } catch {
    return { ok: false };
  }
}

async function pdftotextPage(
  pdfPath: string,
  page: number,
  run: CommandRunner,
  cwd: string,
): Promise<string | null> {
  try {
    const result = await run(
      "pdftotext",
      ["-layout", "-enc", "UTF-8", "-f", String(page), "-l", String(page), pdfPath, "-"],
      {
        cwd,
        timeoutMs: 20_000,
      },
    );
    if (result.code !== 0) return null;
    return result.stdout.trim();
  } catch {
    return null;
  }
}

async function ocrPage(
  pdfPath: string,
  page: number,
  run: CommandRunner,
  cwd: string,
): Promise<{ text: string; confidence: number | null } | "missing" | "failed"> {
  const prefix = `page-${page}`;
  try {
    const raster = await run(
      "pdftoppm",
      ["-png", "-r", "200", "-f", String(page), "-l", String(page), pdfPath, prefix],
      { cwd, timeoutMs: 30_000 },
    );
    if (raster.code !== 0) return "failed";
    const image = `${prefix}-1.png`;
    const ocr = await run("tesseract", [image, "stdout", "tsv", "-l", "eng"], {
      cwd,
      timeoutMs: 45_000,
    });
    if (ocr.code !== 0) return "failed";
    return parseTesseractTsv(ocr.stdout);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return "missing";
    return "failed";
  }
}

export async function extractPdfText(
  bytes: Buffer,
  deps?: { command?: typeof commandOnPath; run?: CommandRunner },
): Promise<ExtractResult> {
  const command = deps?.command ?? commandOnPath;
  const run = deps?.run ?? runCommand;
  const layer = await textLayer(bytes);
  if (!layer.ok) return { ok: false, reason: "pdf", message: EXTRACT_MESSAGES.pdf };
  if (layer.pages.length === 0) return { ok: false, reason: "pdf", message: EXTRACT_MESSAGES.pdf };
  if (layer.pages.length > MAX_PDF_PAGES)
    return { ok: false, reason: "pages", message: EXTRACT_MESSAGES.pages };

  const pdftotext = await command("pdftotext");
  const pdftoppm = await command("pdftoppm");
  const tesseract = await command("tesseract");
  const thin = layer.pages.some((text) => letterCount(text) < MIN_TEXT_CHARS);
  const dir = await mkdtemp(join(tmpdir(), "medisync-note-"));
  const pdfPath = join(dir, "note.pdf");
  try {
    if (thin) await writeFile(pdfPath, bytes);
    const pages: PageExtract[] = [];
    for (let index = 0; index < layer.pages.length; index++) {
      let text = layer.pages[index] ?? "";
      if (pdftotext && letterCount(text) < MIN_TEXT_CHARS) {
        const laid = await pdftotextPage(pdfPath, index + 1, run, dir);
        if (laid && letterCount(laid) > letterCount(text)) text = laid;
      }
      if (letterCount(text) >= MIN_TEXT_CHARS) {
        pages.push({
          page: index + 1,
          method: "text",
          text,
          confidence: null,
          lowConfidence: false,
          chars: text.length,
        });
        continue;
      }
      if (!pdftoppm) return { ok: false, reason: "raster", message: EXTRACT_MESSAGES.raster };
      if (!tesseract)
        return { ok: false, reason: "tesseract", message: EXTRACT_MESSAGES.tesseract };
      const ocr = await ocrPage(pdfPath, index + 1, run, dir);
      if (ocr === "missing")
        return { ok: false, reason: "tesseract", message: EXTRACT_MESSAGES.tesseract };
      if (ocr === "failed") return { ok: false, reason: "pdf", message: EXTRACT_MESSAGES.pdf };
      const confidence = ocr.confidence === null ? null : Math.round(ocr.confidence * 10) / 10;
      pages.push({
        page: index + 1,
        method: "ocr",
        text: ocr.text,
        confidence,
        lowConfidence: confidence === null || confidence < LOW_CONFIDENCE,
        chars: ocr.text.length,
      });
    }
    return {
      ok: true,
      pages,
      text: pages
        .map((page) => page.text)
        .join("\n\n")
        .trim(),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
