import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { recordAudit } from "@/audit";
import { getDb } from "@/db";
import { loadOutsideNote, type StoredFileResult } from "@/notes/store";
import { userOf } from "@/security/access";
import { allows, Role } from "@/security/roles";
import { smartConfig, sourceSystemFor } from "@/smart/config";
import { unseal } from "@/smart/crypto";
import {
  NOTE_TYPES,
  practitionerAuthor,
  scopeAllowsDocumentWrite,
  scopeAllowsEncounterRead,
  searchEncounters,
  vendorForIss,
  type EncounterChoice,
  type NoteVendor,
} from "@/smart/document";
import { isFhirId } from "@/smart/fetch";
import { actorOf } from "@/smart/launch";
import { currentSession } from "@/smart/next";
import { LaunchBanner } from "../../banner";
import { reviewNote } from "../actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "MediSync review note" };

const REVIEW_ERRORS: Record<string, string> = {
  role: "Filing a note needs the provider role.",
  rate: "Too many attempts. Try again in a minute.",
  markup: "The note has to stay plain text, within the length limit.",
  type: "Choose one of the supported note types.",
  empty: "The note has no text to file.",
  encounter: "Choose an encounter that belongs to this patient.",
  scope:
    "This launch cannot create a DocumentReference. Add the write scope on the app registration and launch again.",
  author:
    "Oracle Health requires the logged-in Practitioner as the note author. This launch has no Practitioner.",
  token: "This launch has no write token. Launch again from the EHR.",
  launch: "Open MediSync from your EHR to file a note.",
  filed: "This note is already in the chart.",
};

function banner(result: StoredFileResult) {
  const id = result.createdId ? `DocumentReference/${result.createdId}` : "no document id";
  if (result.ok) {
    const where =
      result.vendor === "epic"
        ? "Epic as an unsigned note (preliminary)"
        : result.vendor === "oracle"
          ? "Oracle Health as a final PDF"
          : "the launching server as an unsigned plain-text note";
    return (
      <p className="sent" role="status">
        Filed to {where}. {id}. Read back HTTP {result.readStatus ?? "?"}.
      </p>
    );
  }
  const status = result.httpStatus ? ` HTTP ${result.httpStatus}.` : "";
  return (
    <p className="notice" role="alert">
      The note was not confirmed in the chart.{status}
      {result.outcome ? ` ${result.outcome}` : ""}
    </p>
  );
}

function vendorCopy(vendor: NoteVendor): string {
  if (vendor === "epic")
    return "Epic receives one plain-text note and leaves it unsigned (preliminary) for you to sign in Epic. The chart copy is the text in the note column.";
  if (vendor === "oracle")
    return "Oracle Health receives the original PDF as a final note under your login. It keeps a single attachment, so check the text before filing. The PDF is the chart copy.";
  return "This server receives one unsigned plain-text note, the same shape Epic accepts. The chart copy is the text in the note column.";
}

export default async function NoteReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; retry?: string; rebuilt?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  if (!z.uuid().safeParse(id).success) notFound();
  const session = await currentSession();
  const ready = session?.authorizedAt && session.patientId ? session : null;
  if (!ready) notFound();
  const db = getDb();
  const note = await loadOutsideNote(db, id);
  if (!note || note.patientId !== ready.patientId) notFound();
  const user = await userOf(db, ready);
  if (!user) notFound();
  const patient = await db.patient.findUnique({
    where: { id: ready.patientId! },
    select: { displayName: true },
  });
  await recordAudit(db, {
    actor: actorOf(ready),
    action: "READ",
    patientId: ready.patientId,
    entityType: "OutsideNote",
    entityId: note.id,
    source: sourceSystemFor(ready.iss),
    details: { view: "note", pages: note.pages.length },
  });

  const vendor = vendorForIss(ready.iss);
  const canFile = allows(user.role, Role.PROVIDER) && note.status !== "filed";
  let choices: EncounterChoice[] = [];
  if (
    canFile &&
    ready.fhirPatientId &&
    ready.writeTokenEnc &&
    scopeAllowsEncounterRead(ready.scope)
  ) {
    try {
      const raw = unseal<unknown>(ready.writeTokenEnc, smartConfig().sessionKey, ready.id);
      const token =
        typeof raw === "string"
          ? raw
          : raw &&
              typeof raw === "object" &&
              typeof (raw as { access?: unknown }).access === "string"
            ? (raw as { access: string }).access
            : null;
      if (token)
        choices = await searchEncounters({
          iss: ready.iss,
          token,
          patientId: ready.fhirPatientId,
        });
    } catch {
      choices = [];
    }
  }
  if (
    ready.encounterId &&
    isFhirId(ready.encounterId) &&
    !choices.some((c) => c.id === ready.encounterId)
  ) {
    choices = [
      {
        id: ready.encounterId,
        label: `Encounter from this launch · ${ready.encounterId}`,
        periodEnd: null,
      },
      ...choices,
    ];
  }
  const selected = note.encounterId ?? ready.encounterId ?? choices[0]?.id ?? "";
  const errorText =
    query.error === "rate" && query.retry && /^\d{1,4}$/.test(query.retry)
      ? `Too many attempts. Try again in ${query.retry} seconds.`
      : query.error
        ? (REVIEW_ERRORS[query.error] ?? null)
        : null;
  const low = note.pages.filter((page) => page.lowConfidence);
  const writeScope = scopeAllowsDocumentWrite(ready.scope);
  const author = practitionerAuthor(ready.fhirUser);

  return (
    <main className="page">
      <header className="masthead">
        <p className="eyebrow">MediSync · outside note</p>
        <h1>Review before filing</h1>
        <p className="lede">
          Source file <span className="mono">{note.filename}</span>. The left column is the text
          read from the PDF. The right column is the note that will be filed. Nothing is written
          until you choose File note to EHR.
        </p>
      </header>
      <LaunchBanner session={ready} name={patient?.displayName ?? null} role={user.role} />
      {note.fileResult ? banner(note.fileResult) : null}
      {errorText ? (
        <p className="notice" role="alert">
          {errorText}
        </p>
      ) : null}
      {query.rebuilt === "1" ? (
        <p className="sent" role="status">
          The note was rebuilt from the extracted text. It is still only a draft.
        </p>
      ) : null}
      {low.length ? (
        <p className="notice" role="status">
          {low.length === 1 ? "1 page has" : `${low.length} pages have`} low confidence. Check the
          extracted text before filing.
        </p>
      ) : null}
      <ul className="fine page-confidence">
        {note.pages.map((page) => (
          <li key={page.page}>
            Page {page.page}:{" "}
            {page.method === "ocr" ? `OCR ${page.confidence ?? "unknown"}%` : "text layer"}
            {page.lowConfidence ? " · low confidence" : ""}
          </li>
        ))}
      </ul>
      <p className="section-lede">{vendorCopy(vendor)}</p>
      {!writeScope && canFile ? (
        <p className="notice">
          This launch&apos;s scope does not include DocumentReference write. Epic needs{" "}
          <span className="mono">patient/DocumentReference.write</span> after
          DocumentReference.Create (Clinical Notes) is on the app. Oracle Health&apos;s{" "}
          <span className="mono">user/DocumentReference.crus</span> already includes create; a
          registration that lists only <span className="mono">user/DocumentReference.write</span>{" "}
          needs that scope in SMART_ORACLE_SCOPE.
        </p>
      ) : null}
      {vendor === "oracle" && canFile && !author ? (
        <p className="notice">
          Oracle Health files the note as the logged-in Practitioner. This launch has no
          Practitioner id, so it cannot be filed there.
        </p>
      ) : null}

      {canFile ? (
        <form action={reviewNote} className="note-form">
          <input type="hidden" name="id" value={note.id} />
          <div className="note-review">
            <div>
              <label htmlFor="extract">Extracted text</label>
              <textarea
                id="extract"
                name="extract"
                className="note-text"
                defaultValue={note.extract}
                spellCheck={false}
              />
            </div>
            <div>
              <label htmlFor="note">Note</label>
              <textarea id="note" name="note" className="note-text" defaultValue={note.note} />
            </div>
          </div>
          <label htmlFor="noteType">Note type</label>
          <select id="noteType" name="noteType" defaultValue={note.noteType}>
            {NOTE_TYPES.map((type) => (
              <option key={type.code} value={type.code}>
                {type.display} ({type.code})
              </option>
            ))}
          </select>
          <label htmlFor="encounterId">Encounter</label>
          {choices.length ? (
            <select id="encounterId" name="encounterId" defaultValue={selected} required>
              {choices.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.label}
                </option>
              ))}
            </select>
          ) : (
            <p className="notice" id="encounterId">
              No encounter is available. Open the chart from a visit, or launch a patient who has
              one. Epic and Oracle Health both file the note on an existing encounter.
            </p>
          )}
          <div className="note-actions">
            <button className="button" type="submit" name="intent" value="rebuild">
              Rebuild note from extracted text
            </button>
            {choices.length ? (
              <button className="button" type="submit" name="intent" value="file">
                File note to EHR
              </button>
            ) : null}
          </div>
        </form>
      ) : (
        <div className="note-review">
          <section aria-labelledby="extract-h">
            <h2 id="extract-h">Extracted text</h2>
            <pre className="note-text">{note.extract || "No text was read from this PDF."}</pre>
          </section>
          <section aria-labelledby="note-h">
            <h2 id="note-h">Note</h2>
            <pre className="note-text">{note.note}</pre>
          </section>
        </div>
      )}
      <p className="fine">
        <Link href="/smart/note">Upload another PDF</Link> ·{" "}
        <Link href="/smart">Back to the chart</Link>
      </p>
    </main>
  );
}
