import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { workspaceAccess } from "@/intake/access";
import { isUploadError, UPLOAD_ERRORS } from "@/intake/validate";
import { allows, Role } from "@/security/roles";
import { AppIcon } from "../app-icons";
import { Submit } from "../app-motion";
import {
  AppShell,
  Empty,
  Group,
  humanize,
  Kpis,
  Notice,
  PageHead,
  plural,
  Pipeline,
  Severity,
} from "../app-shell";
import { StatusPill } from "../site-icons";
import { pullBulkExport } from "./actions";
import { UploadForm } from "./upload-form";
import { formatDisplayNamesInText } from "@/lib/display-name";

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
          patientId: true,
          parsedAt: true,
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

  const totalResources = recent.reduce((a, r) => a + r._count.canonicalResources, 0);
  const totalFindings = recent.reduce((a, r) => a + r._count.mappingIssues, 0);
  const clean = recent.filter((r) => r._count.mappingIssues === 0).length;
  const trend = [...recent].reverse();

  return (
    <AppShell
      route="intake"
      railFoot={
        <>
          <p className="au-label">Synthetic data only</p>
          <p className="au-sub">Original bytes are kept unchanged. Files are limited to 8 MB.</p>
        </>
      }
    >
      <PageHead
        title="Upload a record"
        lede={
          <>
            Add an outside record. MediSync checks it, keeps the original and sends anything it
            cannot map to the <Link href="/review">review queue</Link>.
          </>
        }
      />

      {message ? <Notice>{message}</Notice> : null}
      {query.bulk && /^\d+$/.test(query.bulk) ? (
        <Notice tone="ok">Imported {query.bulk} NDJSON file(s) from the bulk export.</Notice>
      ) : null}

      {source ? (
        <Group
          id="result-h"
          title={query.again === "1" ? "Already stored" : "Stored"}
          lede={
            <>
              {formatDisplayNamesInText(source.filename)} · {FORMAT_LABEL[source.format]} ·{" "}
              {source.byteSize.toLocaleString("en-US")} bytes · {when(source.receivedAt)}
            </>
          }
          aside={
            <StatusPill tone={source._count.mappingIssues === 0 ? "verified" : "caution"}>
              {source._count.mappingIssues === 0
                ? "Clean"
                : `${plural(source._count.mappingIssues, "finding")}`}
            </StatusPill>
          }
        >
          <div className="au-panel au-rise">
            <Pipeline
              label="What happened to this file"
              steps={[
                { label: "Upload", detail: "Checked and stored", state: "done" },
                {
                  label: "Identity gate",
                  detail: source.patientId
                    ? "Patient found, kept as its own source"
                    : "No single patient linked",
                  state: source.patientId ? "done" : "warn",
                },
                {
                  label: "Normalize",
                  detail: source.parsedAt
                    ? `${plural(source._count.canonicalResources, "resource")}`
                    : "Not parsed",
                  state: source.parsedAt ? "done" : "warn",
                },
              ]}
            />
          </div>
          {source._count.mappingIssues === 0 ? (
            <Notice tone="ok">
              No findings. The file stored without a validation or mapping issue.
            </Notice>
          ) : (
            <ul className="au-list">
              {source.mappingIssues.map((issue, i) => (
                <li key={issue.id} className="au-row au-rise" data-i={Math.min(i, 8)}>
                  <Severity severity={issue.severity} />
                  <div className="au-row-body">
                    <p className="au-row-title">{humanize(issue.code)}</p>
                    <p className="au-text">{issue.message}</p>
                    {issue.path ? <p className="au-code">{issue.path}</p> : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {source._count.mappingIssues > source.mappingIssues.length ? (
            <p className="au-sub">
              Showing {source.mappingIssues.length} of {source._count.mappingIssues}. The rest are
              on the review queue.
            </p>
          ) : null}
        </Group>
      ) : null}

      {!access ? (
        <Empty
          icon="lock"
          title="Open MediSync from your EHR to upload a record."
          action={
            <Link className="au-btn" data-variant="primary" href="/smart">
              Go to SMART launch
            </Link>
          }
        />
      ) : canUpload ? (
        <UploadForm />
      ) : (
        <Notice tone="info">
          Uploading a record needs the provider role. You can still read the review queue.
        </Notice>
      )}

      <Group id="recent-h" title="Recent uploads">
        {recent.length === 0 ? (
          <Empty
            icon="record"
            title="No uploads yet. Seeded Synthea files stay on the demo page."
          />
        ) : (
          <>
            <Kpis
              label="Recent upload totals"
              items={[
                { label: "Files", value: recent.length, note: `${clean} clean`, tone: "verified" },
                {
                  label: "Resources",
                  value: totalResources,
                  bars: trend.map((r) => r._count.canonicalResources),
                  note: "Normalized to FHIR R4",
                },
                {
                  label: "Findings",
                  value: totalFindings,
                  bars: trend.map((r) => r._count.mappingIssues),
                  note: totalFindings ? "Sent to review" : "None",
                  tone: totalFindings ? "caution" : "verified",
                },
              ]}
            />
            <ul className="au-list">
              {recent.map((row, i) => (
                <li key={row.id} className="au-row au-row-link au-rise" data-i={Math.min(i, 8)}>
                  <AppIcon name="record" />
                  <div className="au-row-body">
                    <Link className="au-row-title au-stretch" href={`/intake?source=${row.id}`}>
                      {formatDisplayNamesInText(row.filename)}
                    </Link>
                    <p className="au-sub">
                      {FORMAT_LABEL[row.format]} · {when(row.receivedAt)}
                    </p>
                  </div>
                  <span className="au-stat">
                    <span className="au-num">{row._count.canonicalResources}</span>{" "}
                    {row._count.canonicalResources === 1 ? "resource" : "resources"}
                  </span>
                  <StatusPill tone={row._count.mappingIssues ? "caution" : "verified"}>
                    {row._count.mappingIssues
                      ? plural(row._count.mappingIssues, "finding")
                      : "Clean"}
                  </StatusPill>
                </li>
              ))}
            </ul>
          </>
        )}
      </Group>

      {canUpload ? (
        <Group
          id="bulk-h"
          title="Pull a Bulk Data $export"
          lede="Run Patient/$export on a loopback FHIR server or an allowlisted HTTPS host, then ingest the NDJSON. Other remote hosts are refused."
        >
          <form action={pullBulkExport} className="au-inline-form">
            <div className="au-field">
              <label htmlFor="baseUrl">FHIR base URL</label>
              <input
                id="baseUrl"
                name="baseUrl"
                type="url"
                required
                className="au-input"
                placeholder="http://127.0.0.1:4010/fhir"
              />
            </div>
            <Submit variant="quiet">Pull $export</Submit>
          </form>
        </Group>
      ) : null}
    </AppShell>
  );
}
