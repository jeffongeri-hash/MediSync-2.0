import type { Metadata } from "next";
import Link from "next/link";
import { EXTRACT_MESSAGES } from "@/notes/extract";
import { PDF_ERRORS, type PdfError } from "@/notes/validate";
import { allows, Role } from "@/security/roles";
import { currentSession } from "@/smart/next";
import { userOf } from "@/security/access";
import { getDb } from "@/db";
import { LaunchBanner } from "../banner";
import { uploadNote } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "MediSync outside note" };

function notice(query: { error?: string; detail?: string; retry?: string }): string | null {
  const error = query.error;
  if (!error) return null;
  if (error in PDF_ERRORS) return PDF_ERRORS[error as PdfError];
  if (error in EXTRACT_MESSAGES) return EXTRACT_MESSAGES[error as keyof typeof EXTRACT_MESSAGES];
  if (error === "launch") return "Open MediSync from your EHR to file a note.";
  if (error === "role")
    return query.detail?.startsWith("This needs the provider role")
      ? query.detail
      : "Uploading a note needs the provider role.";
  if (error === "rate") {
    const retry = query.retry && /^\d{1,4}$/.test(query.retry) ? query.retry : null;
    return retry
      ? `Too many uploads. Try again in ${retry} seconds.`
      : "Too many uploads. Try again in a minute.";
  }
  return null;
}

export default async function NoteUploadPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; detail?: string; retry?: string }>;
}) {
  const query = await searchParams;
  const session = await currentSession();
  const ready = session?.authorizedAt && session.patientId ? session : null;
  const user = await userOf(getDb(), ready);
  const canUpload = !!user && allows(user.role, Role.PROVIDER);
  const patient = ready
    ? await getDb().patient.findUnique({
        where: { id: ready.patientId! },
        select: { displayName: true },
      })
    : null;
  const message = notice(query);

  return (
    <main className="page">
      <header className="masthead">
        <p className="eyebrow">MediSync · outside note</p>
        <h1>File a scanned note</h1>
        <p className="lede">
          Upload a PDF from another clinic. MediSync reads the text on this server, shows it beside
          the note, and files it only when you choose File note to EHR.
        </p>
        <p className="fine">
          Synthetic data only in this demo. Files are limited to 8 MB. Scanned pages are read with
          local Tesseract, not a cloud service.
        </p>
      </header>
      {message ? (
        <p className="notice" role="alert">
          {message}
        </p>
      ) : null}
      {!ready || !user ? (
        <p>
          Open MediSync from the patient&apos;s chart. <Link href="/smart">Back to the launch</Link>
          .
        </p>
      ) : (
        <>
          <LaunchBanner session={ready} name={patient?.displayName ?? null} role={user.role} />
          {canUpload ? (
            <form action={uploadNote} className="upload-form">
              <label htmlFor="file">PDF</label>
              <input id="file" name="file" type="file" accept="application/pdf,.pdf" required />
              <button className="button" type="submit">
                Read the PDF
              </button>
            </form>
          ) : (
            <p className="notice">Uploading a note needs the provider role.</p>
          )}
          <p className="fine">
            <Link href="/smart">Back to the chart</Link>
          </p>
        </>
      )}
    </main>
  );
}
