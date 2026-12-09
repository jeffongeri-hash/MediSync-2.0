// Checks an uploaded outside record before anything is stored. Messages are fixed strings: they describe the
// file shape, never its clinical contents.
import { parseCcda } from "@/ingest/parse-ccda";
import { parseFhirBundle, parseNdjson } from "@/ingest/parse-fhir";
import type { IngestIssue } from "@/canonical";

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export const UPLOAD_FORMATS = ["FHIR_BUNDLE", "FHIR_NDJSON", "CCDA"] as const;
export type UploadFormat = (typeof UPLOAD_FORMATS)[number];

export const UPLOAD_ERRORS = {
  empty: "The file is empty.",
  size: "Files must be 8 MB or smaller.",
  name: "Use a file name of letters, numbers, spaces, dots, or hyphens (up to 120 characters).",
  binary: "The file is not text.",
  json: "The bundle is not valid JSON.",
  bundle: "This is not a FHIR Bundle with entry resources.",
  ndjson: "The NDJSON file has no valid resources.",
  ccda: "This is not a well-formed C-CDA document.",
  none: "The file parsed, and it contains no patient resources to store.",
} as const;
export type UploadError = keyof typeof UPLOAD_ERRORS;

export function isUploadError(error: string): error is UploadError {
  return Object.prototype.hasOwnProperty.call(UPLOAD_ERRORS, error);
}

export type UploadPreview = {
  filename: string;
  issues: IngestIssue[];
  resourceCount: number;
};

const NAME = /^[\w.\- ]{1,120}$/;

export function safeFilename(raw: string): string | null {
  const base = raw.split(/[/\\]/).pop()?.trim() ?? "";
  if (base === "." || base === "..") return null;
  return NAME.test(base) ? base : null;
}

/** Parses the bytes the way ingest will. A failure here means the file is not stored. */
export function previewUpload(input: {
  filename: string;
  format: UploadFormat;
  bytes: Buffer;
}): { ok: true; preview: UploadPreview } | { ok: false; reason: UploadError } {
  if (input.bytes.length === 0) return { ok: false, reason: "empty" };
  if (input.bytes.length > MAX_UPLOAD_BYTES) return { ok: false, reason: "size" };
  const filename = safeFilename(input.filename);
  if (!filename) return { ok: false, reason: "name" };
  if (input.bytes.includes(0)) return { ok: false, reason: "binary" };
  const text = input.bytes.toString("utf8");
  const parsed =
    input.format === "FHIR_BUNDLE"
      ? parseFhirBundle(text)
      : input.format === "FHIR_NDJSON"
        ? parseNdjson(text)
        : parseCcda(text);
  if (parsed.resources.length > 0)
    return {
      ok: true,
      preview: { filename, issues: parsed.issues, resourceCount: parsed.resources.length },
    };
  const first = parsed.issues.find((i) => i.severity === "ERROR");
  if (input.format === "FHIR_BUNDLE") {
    return { ok: false, reason: first?.message === "Bundle is not valid JSON" ? "json" : "bundle" };
  }
  if (input.format === "FHIR_NDJSON") return { ok: false, reason: "ndjson" };
  return { ok: false, reason: first ? "ccda" : "none" };
}
