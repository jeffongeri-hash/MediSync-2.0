"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { recordAudit } from "@/audit";
import { getDb } from "@/db";
import { log } from "@/log";
import { buildOutsideNote } from "@/notes/note";
import { extractPdfText } from "@/notes/extract";
import {
  createOutsideNote,
  loadOutsideNote,
  saveOutsideNoteDraft,
  saveOutsideNoteResult,
} from "@/notes/store";
import { previewPdf } from "@/notes/validate";
import { RULES } from "@/security/ratelimit";
import { allows, Role, RoleError } from "@/security/roles";
import { smartConfig, sourceSystemFor } from "@/smart/config";
import { unseal } from "@/smart/crypto";
import {
  buildFiledNote,
  fileClinicalNote,
  noteType,
  practitionerAuthor,
  scopeAllowsDocumentWrite,
  scopeAllowsEncounterRead,
  searchEncounters,
  vendorForIss,
  type EncounterChoice,
} from "@/smart/document";
import { isFhirId } from "@/smart/fetch";
import { actorOf } from "@/smart/launch";
import { currentSession, limitAction } from "@/smart/next";
import { userOf } from "@/security/access";

const MAX_EXTRACT = 400_000;
const MAX_NOTE = 200_000;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

type Cred = { access: string; refresh?: string; tokenUrl?: string; clientId?: string };

const backUpload = (q: Record<string, string>) => `/smart/note?${new URLSearchParams(q)}`;
const backNote = (id: string, q: Record<string, string>) =>
  `/smart/note/${id}?${new URLSearchParams(q)}`;

async function access() {
  const session = await currentSession();
  const user = await userOf(getDb(), session);
  return { session: session?.authorizedAt && session.patientId ? session : null, user };
}

function readCred(session: { id: string; writeTokenEnc: string | null }): Cred | null {
  if (!session.writeTokenEnc) return null;
  try {
    const raw = unseal<unknown>(session.writeTokenEnc, smartConfig().sessionKey, session.id);
    if (typeof raw === "string") return { access: raw };
    if (raw && typeof raw === "object" && typeof (raw as { access?: unknown }).access === "string")
      return raw as Cred;
  } catch {
    return null;
  }
  return null;
}

async function refreshAccess(cred: Cred): Promise<string | null> {
  if (!cred.refresh || !cred.tokenUrl) return null;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: cred.refresh,
    ...(cred.clientId ? { client_id: cred.clientId } : {}),
  });
  const res = await fetch(cred.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return null;
  const json = (await res.json().catch(() => null)) as { access_token?: unknown } | null;
  return json && typeof json.access_token === "string" ? json.access_token : null;
}

function plain(raw: string, max: number): boolean {
  return raw.length <= max && !CONTROL.test(raw);
}

export async function uploadNote(formData: FormData) {
  const { session, user } = await access();
  if (!session || !user) redirect(backUpload({ error: "launch" }));
  if (!allows(user.role, Role.PROVIDER))
    redirect(
      backUpload({ error: "role", detail: new RoleError(Role.PROVIDER, user.role).message }),
    );
  const wait = await limitAction(RULES.noteUpload, session);
  if (wait !== null) redirect(backUpload({ error: "rate", retry: String(wait) }));

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) redirect(backUpload({ error: "empty" }));
  if (file.size > 8 * 1024 * 1024) redirect(backUpload({ error: "size" }));
  const bytes = Buffer.from(await file.arrayBuffer());
  const preview = previewPdf({ filename: file.name, bytes, role: user.role });
  if (!preview.ok) redirect(backUpload({ error: preview.reason }));

  const extracted = await extractPdfText(bytes);
  if (!extracted.ok) redirect(backUpload({ error: extracted.reason }));
  const built = buildOutsideNote({
    filename: preview.filename,
    uploadedAt: new Date(),
    text: extracted.text,
  });
  const db = getDb();
  const id = await createOutsideNote(db, {
    patientId: session.patientId!,
    filename: preview.filename,
    bytes,
    extract: extracted.text,
    note: built.text,
    pages: extracted.pages,
    noteType: "11506-3",
  });
  await recordAudit(db, {
    actor: actorOf(session),
    action: "CREATE",
    patientId: session.patientId,
    entityType: "OutsideNote",
    entityId: id,
    source: sourceSystemFor(session.iss),
    details: {
      bytes: bytes.length,
      pages: extracted.pages.length,
      ocrPages: extracted.pages.filter((page) => page.method === "ocr").length,
      lowConfidencePages: extracted.pages.filter((page) => page.lowConfidence).length,
    },
  });
  revalidatePath("/smart/note");
  redirect(`/smart/note/${id}`);
}

export async function reviewNote(formData: FormData) {
  const id = z.uuid().safeParse(formData.get("id"));
  if (!id.success) redirect("/smart/note?error=launch");
  const { session, user } = await access();
  if (!session || !user) redirect(backUpload({ error: "launch" }));
  if (!allows(user.role, Role.PROVIDER)) redirect(backNote(id.data, { error: "role" }));
  const intent = formData.get("intent");
  if (intent !== "rebuild" && intent !== "file") redirect(backNote(id.data, { error: "markup" }));
  const wait = await limitAction(intent === "file" ? RULES.noteFile : RULES.noteUpload, session);
  if (wait !== null) redirect(backNote(id.data, { error: "rate", retry: String(wait) }));

  const db = getDb();
  const note = await loadOutsideNote(db, id.data);
  if (!note || note.patientId !== session.patientId) redirect("/smart/note?error=launch");
  if (note.status === "filed") redirect(backNote(id.data, { error: "filed" }));

  const extract = formData.get("extract");
  const body = formData.get("note");
  if (typeof extract !== "string" || typeof body !== "string")
    redirect(backNote(id.data, { error: "markup" }));
  if (!plain(extract, MAX_EXTRACT) || !plain(body, MAX_NOTE))
    redirect(backNote(id.data, { error: "markup" }));

  const type = noteType(String(formData.get("noteType") ?? ""));
  if (!type) redirect(backNote(id.data, { error: "type" }));

  if (intent === "rebuild") {
    const built = buildOutsideNote({
      filename: note.filename,
      uploadedAt: note.createdAt,
      text: extract,
    });
    await saveOutsideNoteDraft(db, {
      id: note.id,
      sha256: note.sha256,
      extract,
      note: built.text,
      noteType: type.code,
      encounterId: note.encounterId,
    });
    revalidatePath(`/smart/note/${note.id}`);
    redirect(backNote(note.id, { rebuilt: "1" }));
  }

  if (!body.trim()) redirect(backNote(id.data, { error: "empty" }));
  const encounterId = String(formData.get("encounterId") ?? "");
  if (!isFhirId(encounterId)) redirect(backNote(id.data, { error: "encounter" }));
  if (!scopeAllowsDocumentWrite(session.scope)) redirect(backNote(id.data, { error: "scope" }));
  if (!session.fhirPatientId) redirect(backNote(id.data, { error: "launch" }));

  const cred = readCred(session);
  if (!cred) redirect(backNote(id.data, { error: "token" }));
  const vendor = vendorForIss(session.iss);
  const authorRef = practitionerAuthor(session.fhirUser);
  if (vendor === "oracle" && !authorRef) redirect(backNote(id.data, { error: "author" }));

  let choices: EncounterChoice[] = [];
  if (scopeAllowsEncounterRead(session.scope)) {
    try {
      choices = await searchEncounters({
        iss: session.iss,
        token: cred.access,
        patientId: session.fhirPatientId,
        refresh: () => refreshAccess(cred),
      });
    } catch {
      choices = [];
    }
  }
  const known = new Set(choices.map((choice) => choice.id));
  if (session.encounterId && isFhirId(session.encounterId)) known.add(session.encounterId);
  if (!known.has(encounterId)) redirect(backNote(id.data, { error: "encounter" }));

  const periodRaw = choices.find((choice) => choice.id === encounterId)?.periodEnd ?? null;
  const periodEnd = periodRaw ? new Date(periodRaw) : null;
  const at = new Date();
  const built = buildFiledNote({
    vendor,
    patientId: session.fhirPatientId,
    encounterId,
    typeCode: type.code,
    noteText: body,
    pdf: note.pdf,
    title: note.filename,
    authorRef,
    at,
    periodEnd: periodEnd && !Number.isNaN(periodEnd.getTime()) ? periodEnd : null,
  });
  if (!built.ok)
    redirect(backNote(id.data, { error: built.reason === "author" ? "author" : "type" }));

  const confirmation = await fileClinicalNote({
    iss: session.iss,
    token: cred.access,
    vendor: built.note.vendor,
    resource: built.note.resource,
    docStatus: built.note.docStatus,
    patientId: session.fhirPatientId,
    typeCode: type.code,
    refresh: () => refreshAccess(cred),
  });
  const lowConfidencePages = note.pages.filter((page) => page.lowConfidence).length;
  await saveOutsideNoteResult(db, {
    id: note.id,
    sha256: note.sha256,
    extract,
    note: body,
    noteType: type.code,
    encounterId,
    status: confirmation.ok ? "filed" : "failed",
    fileResult: { ...confirmation, lowConfidencePages },
  });
  await recordAudit(db, [
    {
      actor: user.actor,
      action: "CREATE",
      patientId: session.patientId,
      entityType: "DocumentReference",
      entityId: confirmation.createdId,
      source: sourceSystemFor(session.iss),
      details: {
        vendor: confirmation.vendor,
        noteType: type.code,
        httpStatus: confirmation.httpStatus,
        readStatus: confirmation.readStatus,
        readBack: confirmation.readBack,
        docStatus: confirmation.docStatus,
        ok: confirmation.ok,
        outcome: confirmation.outcome,
        lowConfidencePages,
      },
    },
    ...(confirmation.readStatus != null
      ? [
          {
            actor: user.actor,
            action: "READ" as const,
            patientId: session.patientId,
            entityType: "DocumentReference",
            entityId: confirmation.createdId,
            source: sourceSystemFor(session.iss),
            details: {
              readBack: confirmation.readBack,
              httpStatus: confirmation.readStatus,
            },
          },
        ]
      : []),
  ]);
  log(confirmation.ok ? "info" : "warn", "note_file", {
    status: confirmation.httpStatus,
    code: confirmation.ok ? "ok" : "failed",
  });
  revalidatePath(`/smart/note/${note.id}`);
  redirect(`/smart/note/${note.id}`);
}
