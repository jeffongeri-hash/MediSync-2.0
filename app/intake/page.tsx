import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { workspaceAccess } from "@/intake/access";
import { isUploadError, UPLOAD_ERRORS } from "@/intake/validate";
import { allows, Role } from "@/security/roles";
import { pullBulkExport, uploadRecord } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "MediSync Upload" };

const FORMAT_LABEL = {
  FHIR_BUNDLE: "FHIR R4 bundle",
  FHIR_NDJSON: "FHIR NDJSON",
  CCDA: "C-CDA",
} as const;

const when = (d: Date) => d.toISOString().replace("T", " ").slice(0, 16) + " UTC";

function notice(query: { error?: string; detail?: string; retry?: string }): string | null {
  const error = query.error;
  if (!error) return null;
  if (isUploadError(error)) return UPLOAD_ERRORS[error];
  if (error === "launch") return "Open MediSync from your EHR to upload a record.";
  if (error === "format") return "Choose FHIR bundle, NDJSON, or C-CDA.";
  if (error === "bulk")
    return "Bulk export needs a loopback FHIR base URL or an allowlisted HTTPS host, and the export has to finish with at least one file.";
  if (error === "role")
    return query.detail?.startsWith("This needs the provider role")
      ? query.detail
      : "Uploading a record needs the provider role.";
  if (error === "rate") {
    const retry = query.retry && /^\d{1,4}$/.test(query.retry) ? query.retry : null;
    return retry
      ? `Too many uploads. Try again in ${retry} seconds.`
      : "Too many uploads. Try again in a minute.";
  }
  return null;
}

export default async function IntakePage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    detail?: string;
    retry?: string;
    source?: string;
    again?: string;
    bulk?: string;
  }>;
}) {
  const query = await searchParams;
  const access = await workspaceAccess();
  const canUpload = access !== null && allows(access.role, Role.PROVIDER);
  const db = getDb();
  const sourceId = z.uuid().safeParse(query.source);
  const source = sourceId.success
    ? await db.sourceRecord.findFirst({
        where: { id: sourceId.data, sourceSystem: { startsWith: "upload-" } },
        select: {
          id: true,
          filename: true,
          format: true,
          byteSize: true,
          receivedAt: true,
          _count: { select: { canonicalResources: true, mappingIssues: true } },
          mappingIssues: {
            orderBy: { createdAt: "asc" },
            take: 40,
            select: { id: true, severity: true, code: true, message: true, path: true },
          },
        },
      })
    : null;
  if (query.source && !source) notFound();
  const recent = access
    ? await db.sourceRecord.findMany({
        where: { sourceSystem: { startsWith: "upload-" } },
        orderBy: { receivedAt: "desc" },
        take: 15,
        select: {
          id: true,
          filename: true,
          format: true,
          receivedAt: true,
          _count: { select: { canonicalResources: true, mappingIssues: true } },
        },
      })
    : [];
  const message = notice(query);

  return (
    <main className="page">
      <header className="masthead">
        <p className="eyebrow">MediSync · outside records</p>
        <h1>Upload a record</h1>
        <p className="lede">
          Add a FHIR R4 bundle, a Bulk Data NDJSON file, or a C-CDA document. MediSync checks the
          file before storing it, keeps the original bytes, and puts anything it cannot map on the{" "}
          <Link href="/review">review queue</Link>.
        </p>
        <p className="fine">Synthetic data only. Files are limited to 8 MB.</p>
      </header>

      {message ? <p className="notice">{message}</p> : null}
      {!access ? (
        <p>Open MediSync from your EHR to upload a record.</p>
      ) : canUpload ? (
        <form action={uploadRecord} className="upload-form">
          <label htmlFor="file">File</label>
          <input id="file" name="file" type="file" required />
          <label htmlFor="format">Format</label>
          <select id="format" name="format" defaultValue="FHIR_BUNDLE">
            <option value="FHIR_BUNDLE">FHIR R4 bundle (JSON)</option>
            <option value="FHIR_NDJSON">FHIR Bulk Data (NDJSON)</option>
            <option value="CCDA">C-CDA (XML)</option>
          </select>
          <button className="button" type="submit">
            Check and store
          </button>
        </form>
      ) : (
        <p className="notice">
          Uploading a record needs the provider role. You can still read the review queue.
        </p>
      )}

      {canUpload ? (
        <form action={pullBulkExport} className="upload-form">
          <h2>Pull a Bulk Data $export</h2>
          <p className="section-lede">
            Kick off Patient/$export on a loopback FHIR server, or on an allowlisted HTTPS host,
            then ingest the NDJSON. A remote host is refused.
          </p>
          <label htmlFor="baseUrl">FHIR base URL</label>
          <input
            id="baseUrl"
            name="baseUrl"
            type="url"
            required
            placeholder="http://127.0.0.1:4010/fhir"
          />
          <button className="button" type="submit">
            Pull $export
          </button>
        </form>
      ) : null}
      {query.bulk && /^\d+$/.test(query.bulk) ? (
        <p className="sent">Imported {query.bulk} NDJSON file(s) from the bulk export.</p>
      ) : null}

      {source ? (
        <section aria-labelledby="result-h">
          <h2 id="result-h">{query.again === "1" ? "Already stored" : "Stored"}</h2>
          <p className="section-lede">
            {source.filename} · {FORMAT_LABEL[source.format]} ·{" "}
            {source.byteSize.toLocaleString("en-US")} bytes ·{" "}
            {source._count.canonicalResources.toLocaleString("en-US")} resources ·{" "}
            {source._count.mappingIssues.toLocaleString("en-US")} findings ·{" "}
            {when(source.receivedAt)}
          </p>
          {source._count.mappingIssues === 0 ? (
            <p className="sent">
              No findings. The file stored without a validation or mapping issue.
            </p>
          ) : (
            <div className="table-scroll">
              <table className="ledger">
                <thead>
                  <tr>
                    <th scope="col">Severity</th>
                    <th scope="col">Code</th>
                    <th scope="col">What to check</th>
                  </tr>
                </thead>
                <tbody>
                  {source.mappingIssues.map((issue) => (
                    <tr key={issue.id}>
                      <td>
                        <span className={`pill pill-sev pill-sev-${issue.severity.toLowerCase()}`}>
                          {issue.severity}
                        </span>
                      </td>
                      <td className="mono">{issue.code}</td>
                      <td className="wrap">
                        {issue.message}
                        {issue.path ? <span className="fine"> {issue.path}</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {source._count.mappingIssues > source.mappingIssues.length ? (
            <p className="fine">
              Showing {source.mappingIssues.length} of {source._count.mappingIssues}. The rest are
              on the review queue.
            </p>
          ) : null}
        </section>
      ) : null}

      <section aria-labelledby="recent-h">
        <h2 id="recent-h">Recent uploads</h2>
        {recent.length === 0 ? (
          <p className="section-lede">
            No uploads yet. Seeded Synthea files stay on the demo page.
          </p>
        ) : (
          <div className="table-scroll">
            <table className="ledger">
              <thead>
                <tr>
                  <th scope="col">File</th>
                  <th scope="col">Format</th>
                  <th scope="col">Resources</th>
                  <th scope="col">Findings</th>
                  <th scope="col">Received</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((row) => (
                  <tr key={row.id}>
                    <th scope="row">
                      <Link href={`/intake?source=${row.id}`}>{row.filename}</Link>
                    </th>
                    <td>{FORMAT_LABEL[row.format]}</td>
                    <td>{row._count.canonicalResources}</td>
                    <td>{row._count.mappingIssues}</td>
                    <td>{when(row.receivedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
