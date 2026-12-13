// A scanned outside note, before it is stored. Same size and file-name rules as chart intake.
// The message describes the file shape, never its contents. Chart bundles stay on previewUpload,
// which still rejects binary files.
import { MAX_UPLOAD_BYTES, safeFilename, UPLOAD_ERRORS } from "@/intake/validate";

export { MAX_UPLOAD_BYTES };

export const PDF_ERRORS = {
  empty: UPLOAD_ERRORS.empty,
  size: UPLOAD_ERRORS.size,
  name: UPLOAD_ERRORS.name,
  pdf: "This is not a PDF.",
  role: "Uploading a note needs the provider role.",
} as const;
export type PdfError = keyof typeof PDF_ERRORS;

const ROLES = new Set(["PROVIDER", "ADMIN"]);

/** True when the PDF header appears in the first 1 KB (a preamble before %PDF- is allowed). */
export function looksLikePdf(bytes: Buffer): boolean {
  return bytes.subarray(0, 1024).toString("latin1").includes("%PDF-");
}

export function previewPdf(input: {
  filename: string;
  bytes: Buffer;
  role: string;
}): { ok: true; filename: string } | { ok: false; reason: PdfError } {
  if (!ROLES.has(input.role)) return { ok: false, reason: "role" };
  if (input.bytes.length === 0) return { ok: false, reason: "empty" };
  if (input.bytes.length > MAX_UPLOAD_BYTES) return { ok: false, reason: "size" };
  const filename = safeFilename(input.filename);
  if (!filename) return { ok: false, reason: "name" };
  if (!filename.toLowerCase().endsWith(".pdf")) return { ok: false, reason: "pdf" };
  if (!looksLikePdf(input.bytes)) return { ok: false, reason: "pdf" };
  return { ok: true, filename };
}
