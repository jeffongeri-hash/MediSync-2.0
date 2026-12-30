import type { Metadata } from "next";
import Link from "next/link";
import { recordAudit } from "@/audit";
import { getDb } from "@/db";
import { RECONCILE_SOURCE } from "@/reconcile/run";
import { RECONCILE_WRITE_TYPES, supports, type CapabilitySummary } from "@/smart/capability";
import { serverLabel, smartServers, type SmartServer } from "@/smart/config";
import type { QueryOutcome } from "@/smart/fetch";
import { actorOf, LAUNCH_ERRORS } from "@/smart/launch";
import { currentSession } from "@/smart/next";
import { OUTSIDE_FORMATS, outsideOptionLabel } from "@/smart/outside";
import { AppIcon } from "../app-icons";
import { PendingSkeleton, Submit } from "../app-motion";
import { AppShell, Empty, Group, Kpis, Meter, Notice, PageHead, Pipeline } from "../app-shell";
import { StatusPill } from "../site-icons";
import { startSmartRun } from "./actions";
import { LaunchBanner } from "./banner";
import { userOf } from "@/security/access";
import { allows, Role } from "@/security/roles";
import { formatDisplayName } from "@/lib/display-name";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "MediSync SMART launch" };

const ERRORS: Record<string, string> = {
  ...LAUNCH_ERRORS,
  outside_record: "Pick one of the synthetic outside records.",
};

const when = (d: Date) => d.toISOString().replace("T", " ").slice(0, 16) + " UTC";

function queryResult(q: QueryOutcome): string {
  if (q.ok) return "ok";
  if (q.error === "page_limit") return "capped (page_limit)";
  if (q.error === "time_budget") return "stopped (time_budget)";
  if (q.error === "timeout") return "timed out";
  return `failed (${q.error ?? "error"})`;
}
function NotLaunched() {
  // Settings are optional for the rest of the app; without them there is nothing to launch.
  let servers: SmartServer[] = [];
  try {
    servers = smartServers();
  } catch {
    servers = [];
  }
  return (
    <>
      <Pipeline
        label="Launch steps"
        steps={[
          { label: "Launch from the EHR", detail: "EHR or standalone", state: "active" },
          { label: "Read the chart", detail: "FHIR R4 at launch", state: "todo" },
          { label: "Reconcile", detail: "Against an outside record", state: "todo" },
          { label: "Write back", detail: "Accepted lines", state: "todo" },
        ]}
      />
      <Group
        id="launch-h"
        title="Start a launch"
        lede={
          <>
            No completed launch in this browser. In the EHR, open MediSync from the patient&apos;s
            chart (EHR launch), or start a standalone launch below and choose a test patient at the
            EHR&apos;s sign-in.
          </>
        }
      >
        {servers.length ? (
          <ul className="au-servers" aria-label="Standalone launch">
            {servers.map((s, i) => (
              <li key={s.name} className="au-server au-rise" data-i={i}>
                <span className="au-server-art" aria-hidden="true">
                  <AppIcon name="launch" size="lg" />
                  <span className="au-flow">
                    <span />
                    <span />
                    <span />
                  </span>
                  <AppIcon name="identity" size="lg" />
                </span>
                <p className="au-row-title">{serverLabel(s.iss)}</p>
                <p className="au-code">{s.iss}</p>
                <a
                  className="au-btn"
                  data-variant={i === 0 ? "primary" : "quiet"}
                  href={`/smart/login?server=${encodeURIComponent(s.name)}`}
                  aria-label={`Standalone launch: ${serverLabel(s.iss)} (${s.name})`}
                >
                  Standalone launch
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <Notice>{LAUNCH_ERRORS.config}</Notice>
        )}
      </Group>
      <Group id="setup-h" title="Launch endpoints">
        <dl className="au-endpoints">
          <div>
            <dt>EHR launch URL</dt>
            <dd className="au-code">/smart/launch</dd>
          </div>
          <div>
            <dt>Redirect URI</dt>
            <dd className="au-code">/smart/callback</dd>
          </div>
          <div>
            <dt>Setup steps</dt>
            <dd className="au-code">docs/EPIC_SANDBOX.md, docs/ORACLE_SANDBOX.md</dd>
          </div>
        </dl>
      </Group>
    </>
  );
}

export default async function SmartPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const session = await currentSession();
  const db = getDb();
  const ready = session?.authorizedAt && session.patientId ? session : null;

  const patient = ready
    ? await db.patient.findUnique({
        where: { id: ready.patientId! },
        select: { id: true, displayName: true, birthDate: true },
      })
    : null;
  const outside = ready
    ? await db.patient.findMany({
        where: {
          id: { not: ready.patientId! },
          sourceRecords: { some: { format: { in: [...OUTSIDE_FORMATS] } } },
        },
        orderBy: { displayName: "asc" },
        select: {
          id: true,
          displayName: true,
          birthDate: true,
          sourceSystem: true,
          sourceRecords: { select: { format: true } },
        },
      })
    : [];
  const latestRun = ready
    ? await db.reconciliationRun.findFirst({
        where: { patientId: ready.patientId! },
        orderBy: { createdAt: "desc" },
        select: { id: true, createdAt: true, incomingPatientId: true },
      })
    : null;
  if (ready && patient)
    await recordAudit(db, {
      actor: actorOf(ready),
      action: "READ",
      patientId: patient.id,
      entityType: "Patient",
      entityId: patient.id,
      source: RECONCILE_SOURCE,
      details: { view: "smart" },
    });

  const user = await userOf(db, ready);
  const canRun = !!user && allows(user.role, Role.PROVIDER);
  const fetchSummary = (ready?.fetchSummary ?? {}) as {
    queries?: QueryOutcome[];
    capability?: CapabilitySummary | null;
  };
  // Suggest the outside record with the same name and birth date (a demo heuristic, not patient matching).
  const samePerson = (o: (typeof outside)[number]) =>
    !!patient?.displayName &&
    o.displayName === patient.displayName &&
    o.birthDate?.getTime() === patient.birthDate?.getTime();
  const suggested = latestRun?.incomingPatientId ?? outside.find(samePerson)?.id ?? "";

  const queries = fetchSummary.queries ?? [];
  const okQueries = queries.filter((q) => q.ok).length;
  const resources = queries.reduce((a, q) => a + q.count, 0);
  const maxCount = Math.max(1, ...queries.map((q) => q.count));
  const cap = fetchSummary.capability ?? null;
  const writable = cap
    ? RECONCILE_WRITE_TYPES.filter((t) => supports(cap, t, "create") || supports(cap, t, "update"))
        .length
    : 0;

  return (
    <AppShell route="smart">
      <PageHead
        title={patient?.displayName ? formatDisplayName(patient.displayName) : "SMART on FHIR launch"}
        lede="MediSync reads the launched patient's chart from the EHR (problems, medications, allergies, encounters) and reconciles it against another stored chart. Accepted lines can be committed back to the launching EHR."
        meta={<StatusPill tone="neutral">Synthetic data only</StatusPill>}
        actions={
          ready && latestRun ? (
            <Link className="au-btn" data-variant="quiet" href={`/reconcile/${ready.patientId}`}>
              Open the review
            </Link>
          ) : null
        }
      />
      {error ? <Notice>{ERRORS[error] ?? "The launch failed. Launch again."}</Notice> : null}
      {!ready ? (
        <NotLaunched />
      ) : (
        <>
          <Pipeline
            label="Launch steps"
            steps={[
              { label: "Launch from the EHR", state: "done" },
              {
                label: "Read the chart",
                detail: `${okQueries} of ${queries.length} queries ok`,
                state: okQueries === queries.length ? "done" : "warn",
              },
              { label: "Reconcile", state: latestRun ? "done" : "active" },
              { label: "Write back", state: latestRun ? "active" : "todo" },
            ]}
          />
          <LaunchBanner session={ready} name={patient?.displayName ?? null} role={user?.role} />
          <Kpis
            label="Launch totals"
            items={[
              {
                label: "Resources read",
                value: resources,
                bars: queries.map((q) => q.count),
                note: "FHIR R4 at launch",
              },
              {
                label: "Queries ok",
                value: okQueries,
                unit: `/ ${queries.length}`,
                note: okQueries === queries.length ? "Complete read" : "Partial read",
                tone: okQueries === queries.length ? "verified" : "caution",
              },
              {
                label: "Writable types",
                value: writable,
                unit: `/ ${RECONCILE_WRITE_TYPES.length}`,
                note: cap ? "Declared by the server" : "Capability unavailable",
                tone: cap ? "neutral" : "caution",
              },
            ]}
          />

          <Group
            id="reconcile-h"
            title="Reconcile an outside record"
            className="au-panel"
            lede="The chart read at launch is the current side. Pick another stored chart: a synthetic C-CDA, a chart read from another EHR, or a file uploaded at intake."
          >
            {canRun ? (
              <form action={startSmartRun} className="au-inline-form">
                <div className="au-field">
                  <label htmlFor="incomingPatientId">Outside record</label>
                  <select
                    id="incomingPatientId"
                    name="incomingPatientId"
                    defaultValue={suggested}
                    required
                    className="au-input"
                  >
                    <option value="" disabled>
                      Choose an outside record
                    </option>
                    {outside.map((o) => (
                      <option key={o.id} value={o.id}>
                        {outsideOptionLabel(
                          {
                            id: o.id,
                            displayName: o.displayName ? formatDisplayName(o.displayName) : o.displayName,
                            sourceSystem: o.sourceSystem,
                            formats: o.sourceRecords.map((r) => r.format),
                          },
                          samePerson(o),
                        )}
                      </option>
                    ))}
                  </select>
                </div>
                <Submit>Start reconciliation</Submit>
                <PendingSkeleton label="Comparing the two charts…" />
              </form>
            ) : (
              <Notice tone="info">
                Your role ({user?.role.toLowerCase() ?? "none"}) can view this launch. Starting a
                reconciliation needs the provider role; ask an administrator to grant it.
              </Notice>
            )}
            {latestRun ? <p className="au-sub">Latest run {when(latestRun.createdAt)}</p> : null}
          </Group>

          <Group
            id="read-h"
            title="Read at launch"
            lede={
              <>
                Granted scope: <span className="au-code">{ready.scope ?? "not reported"}</span>
              </>
            }
          >
            {queries.length === 0 ? (
              <Empty icon="record" title="No queries were recorded for this launch." />
            ) : (
              <table
                className="au-cards au-queries"
                data-cols="3"
                role="table"
                aria-labelledby="read-h"
              >
                <thead className="sr-only" role="rowgroup">
                  <tr role="row">
                    <th scope="col" role="columnheader">
                      Query
                    </th>
                    <th scope="col" role="columnheader">
                      Result
                    </th>
                    <th scope="col" role="columnheader">
                      Resources
                    </th>
                    <th scope="col" role="columnheader">
                      Requests
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {queries.map((q, i) => (
                    <tr
                      key={q.label}
                      role="row"
                      className="au-card au-query au-rise"
                      data-i={Math.min(i, 8)}
                    >
                      <th scope="row" role="rowheader" className="au-code">
                        {q.label}
                      </th>
                      <td role="cell">
                        <StatusPill tone={q.ok ? "verified" : "caution"}>
                          {queryResult(q)}
                        </StatusPill>
                      </td>
                      <td role="cell" className="au-query-count">
                        <span className="au-big">{q.count}</span>
                        <span className="au-sub" aria-hidden="true">
                          {q.count === 1 ? "resource" : "resources"}
                        </span>
                        <span aria-hidden="true" className="au-query-meter">
                          <svg viewBox="0 0 100 6" preserveAspectRatio="none">
                            <rect className="au-seg-track" width="100" height="6" />
                            <rect
                              className="au-meter-fill"
                              width={(q.count / maxCount) * 100}
                              height="6"
                            />
                          </svg>
                        </span>
                      </td>
                      <td role="cell" className="au-sub">
                        {q.pages}
                        <span aria-hidden="true"> {q.pages === 1 ? "request" : "requests"}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Group>

          <Group
            id="write-h"
            title="Write-back the server declares"
            lede={
              cap ? (
                <>
                  From <span className="au-code">{cap.iss}/metadata</span> (
                  {cap.software ?? "software not stated"}). Run{" "}
                  <span className="au-code">pnpm smart:capability</span> for the full report.
                </>
              ) : undefined
            }
          >
            {cap ? (
              <>
                <Meter
                  value={writable}
                  max={RECONCILE_WRITE_TYPES.length}
                  label="Writable resource types"
                />
                <table className="au-cards au-caps" role="table" aria-labelledby="write-h">
                  <thead role="rowgroup" className="au-caps-head">
                    <tr role="row">
                      <th scope="col" role="columnheader">
                        Type
                      </th>
                      <th scope="col" role="columnheader">
                        create
                      </th>
                      <th scope="col" role="columnheader">
                        update
                      </th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {RECONCILE_WRITE_TYPES.map((t, i) => (
                      <tr
                        key={t}
                        role="row"
                        className="au-card au-cap au-rise"
                        data-i={Math.min(i, 8)}
                      >
                        <th scope="row" role="rowheader">
                          {t}
                        </th>
                        {(["create", "update"] as const).map((op) => {
                          const yes = supports(cap, t, op);
                          return (
                            <td key={op} role="cell">
                              <span className="au-cap-chip" data-yes={yes ? "true" : "false"}>
                                {yes ? "yes" : "-"}
                              </span>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            ) : (
              <Empty
                icon="alert"
                title="The server's CapabilityStatement could not be read at launch."
              />
            )}
          </Group>
        </>
      )}
    </AppShell>
  );
}
