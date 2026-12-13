// The uploaded scan and the clinician's note, sealed like other chart text. Page rows keep
// method and confidence only; the words stay in the sealed columns.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Db } from "@/db";
import type { PageExtract } from "@/notes/extract";
import { openText, sealText } from "@/security/crypt";
import type { FileConfirmation, NoteVendor } from "@/smart/document";

const pdfAad = (sha: string) => `outside_notes.pdf:${sha}`;
const fieldAad = (sha: string, field: "extract" | "note") => `outside_notes.${field}:${sha}`;

const pageSchema = z.object({
  page: z.number(),
  method: z.enum(["text", "ocr"]),
  confidence: z.number().nullable(),
  lowConfidence: z.boolean(),
  chars: z.number(),
});

const fileSchema = z.object({
  ok: z.boolean(),
  vendor: z.enum(["epic", "oracle", "plain"]),
  httpStatus: z.number().nullable(),
  createdId: z.string().nullable(),
  readStatus: z.number().nullable(),
  readBack: z.boolean(),
  docStatus: z.enum(["preliminary", "final"]),
  outcome: z.string().nullable(),
  lowConfidencePages: z.number(),
});

export type StoredFileResult = z.infer<typeof fileSchema>;
export type StoredPage = z.infer<typeof pageSchema>;

const pageMeta = (page: PageExtract): StoredPage => ({
  page: page.page,
  method: page.method,
  confidence: page.confidence,
  lowConfidence: page.lowConfidence,
  chars: page.chars,
});

export async function createOutsideNote(
  db: Db,
  input: {
    patientId: string;
    filename: string;
    bytes: Buffer;
    extract: string;
    note: string;
    pages: PageExtract[];
    noteType: string;
  },
): Promise<string> {
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const row = await db.outsideNote.create({
    data: {
      patientId: input.patientId,
      filename: input.filename,
      byteSize: input.bytes.length,
      sha256,
      pdfEnc: sealText(input.bytes.toString("base64"), pdfAad(sha256)),
      extractEnc: sealText(input.extract, fieldAad(sha256, "extract")),
      noteEnc: sealText(input.note, fieldAad(sha256, "note")),
      pages: input.pages.map(pageMeta),
      noteType: input.noteType,
    },
    select: { id: true },
  });
  return row.id;
}

export type LoadedNote = {
  id: string;
  patientId: string;
  filename: string;
  byteSize: number;
  sha256: string;
  pdf: Buffer;
  extract: string;
  note: string;
  pages: StoredPage[];
  noteType: string;
  encounterId: string | null;
  status: string;
  createdAt: Date;
  fileResult: StoredFileResult | null;
};

export async function loadOutsideNote(db: Db, id: string): Promise<LoadedNote | null> {
  const row = await db.outsideNote.findUnique({ where: { id } });
  if (!row) return null;
  const pages = z.array(pageSchema).safeParse(row.pages);
  const fileResult = row.fileResult == null ? null : fileSchema.safeParse(row.fileResult);
  return {
    id: row.id,
    patientId: row.patientId,
    filename: row.filename,
    byteSize: row.byteSize,
    sha256: row.sha256,
    pdf: Buffer.from(openText(row.pdfEnc, pdfAad(row.sha256)), "base64"),
    extract: openText(row.extractEnc, fieldAad(row.sha256, "extract")),
    note: openText(row.noteEnc, fieldAad(row.sha256, "note")),
    pages: pages.success ? pages.data : [],
    noteType: row.noteType,
    encounterId: row.encounterId,
    status: row.status,
    createdAt: row.createdAt,
    fileResult: fileResult?.success ? fileResult.data : null,
  };
}

export async function saveOutsideNoteDraft(
  db: Db,
  input: {
    id: string;
    sha256: string;
    extract: string;
    note: string;
    noteType: string;
    encounterId: string | null;
  },
): Promise<void> {
  await db.outsideNote.update({
    where: { id: input.id },
    data: {
      extractEnc: sealText(input.extract, fieldAad(input.sha256, "extract")),
      noteEnc: sealText(input.note, fieldAad(input.sha256, "note")),
      noteType: input.noteType,
      encounterId: input.encounterId,
    },
  });
}

export async function saveOutsideNoteResult(
  db: Db,
  input: {
    id: string;
    sha256: string;
    extract: string;
    note: string;
    noteType: string;
    encounterId: string;
    status: "filed" | "failed";
    fileResult: FileConfirmation & { lowConfidencePages: number; vendor: NoteVendor };
  },
): Promise<void> {
  const fileResult: StoredFileResult = {
    ok: input.fileResult.ok,
    vendor: input.fileResult.vendor,
    httpStatus: input.fileResult.httpStatus,
    createdId: input.fileResult.createdId,
    readStatus: input.fileResult.readStatus,
    readBack: input.fileResult.readBack,
    docStatus: input.fileResult.docStatus,
    outcome: input.fileResult.outcome,
    lowConfidencePages: input.fileResult.lowConfidencePages,
  };
  await db.outsideNote.update({
    where: { id: input.id },
    data: {
      extractEnc: sealText(input.extract, fieldAad(input.sha256, "extract")),
      noteEnc: sealText(input.note, fieldAad(input.sha256, "note")),
      noteType: input.noteType,
      encounterId: input.encounterId,
      status: input.status,
      fileResult,
    },
  });
}
