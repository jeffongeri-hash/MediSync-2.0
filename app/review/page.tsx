import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { getDb } from "@/db";
import { workspaceAccess } from "@/intake/access";
import { allows, Role } from "@/security/roles";
import { AppIcon } from "../app-icons";
import { FlipGroup, SegmentLinks, Submit } from "../app-motion";
import {
  AppShell,
  Empty,
  humanize,
  Kpis,
  Meter,
  Notice,
  PageHead,
  SegmentBar,
  Severity,
} from "../app-shell";
import { closeReviewItem } from "./actions";
import { formatDisplayName, formatDisplayNamesInText } from "@/lib/display-name";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "MediSync Review" };

const SEVERITY = z.enum(["ERROR", "WARNING", "INFO"]);
const PAGE = 80;

const when = (d: Date) => d.toISOString().replace("T", " ").slice(0, 16) + " UTC";

function banner(query: {
  error?: string;
  detail?: string;
  retry?: string;
  closed?: string;
}): string | null {
  if (query.closed) return "Marked closed. A later mapping run will not raise this item again.";
  if (query.error === "launch") return "Open MediSync from your EHR to review findings.";
  if (query.error === "role")
    return query.detail?.startsWith("This needs the provider role")
      ? query.detail
      : "Closing a review item needs the provider role.";
  if (query.error === "rate") {
    const retry = query.retry && /^\d{1,4}$/.test(query.retry) ? query.retry : null;
    return retry
      ? `Too many updates. Try again in ${retry} seconds.`
      : "Too many updates. Try again in a minute.";
  }
  if (query.error === "closed") return "That item is already closed.";
  if (query.error === "bad") return "That review item could not be updated.";
  return null;
}

export default async function ReviewPage({
  searchParams,
}: {
  searchParams: Promise<{
    severity?: string;
    error?: string;
    detail?: string;
    retry?: string;
    closed?: string;
  }>;
}) {
  const query = await searchParams;
  const access = await workspaceAccess();
  const severity = SEVERITY.safeParse(query.severity);
  const canClose = access !== null && allows(access.role, Role.PROVIDER);
  const db = getDb();
  const where = {
    status: "OPEN" as const,
    ...(severity.success ? { severity: severity.data } : {}),
  };
  const [grouped, issues] = access
    ? await Promise.all([
        db.mappingIssue.groupBy({
          by: ["severity"],
          where: { status: "OPEN" },
          _count: { _all: true },
        }),
        db.mappingIssue.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: PAGE,
          select: {
            id: true,
            severity: true,
            code: true,
            message: true,
            path: true,
            stage: true,
            createdAt: true,
            patient: { select: { displayName: true } },
            sourceRecord: { select: { filename: true, format: true } },
          },
        }),
      ])
    : [[], []];
  const counts = { ERROR: 0, WARNING: 0, INFO: 0 };
  for (const row of grouped) counts[row.severity] = row._count._all;
  const open = counts.ERROR + counts.WARNING + counts.INFO;
  const message = banner(query);

  const [closedCount, byCodeSev] = access
    ? await Promise.all([
        db.mappingIssue.count({ where: { status: { in: ["RESOLVED", "IGNORED"] } } }),
        db.mappingIssue.groupBy({
          by: ["code", "severity", "stage"],
          where: { status: "OPEN" },
          _count: { _all: true },
        }),
      ])
    : [0, []];
  const totals = new Map<string, number>();
  for (const r of byCodeSev) totals.set(r.code, (totals.get(r.code) ?? 0) + r._count._all);
  const byCode = [...totals].sort((x, y) => y[1] - x[1]).slice(0, 5);
  const stages = new Map<string, number>();
  for (const r of byCodeSev) stages.set(r.stage, (stages.get(r.stage) ?? 0) + r._count._all);
  const byStage = [...stages].sort((x, y) => y[1] - x[1]);
  const active = severity.success ? severity.data : null;
  const top = byCode[0]?.[1] ?? 0;

  return (
    <AppShell
      route="review"
      railFoot={
        access ? (
          <>
            <p className="au-label">Closed so far</p>
            <p className="au-foot-value">
              {closedCount.toLocaleString("en-US")}
              <span> / {(closedCount + open).toLocaleString("en-US")}</span>
            </p>
            <Meter value={closedCount} max={closedCount + open} label="Findings closed" />
          </>
        ) : undefined
      }
    >
      <PageHead
        title="Review queue"
        lede="Codes and sections MediSync could not map, and validation findings from ingest. Nothing here is dropped. Resolve an item once handled, or ignore it so it is not raised again."
        actions={
          <Link className="au-btn" data-variant="primary" href="/intake">
            Upload an outside record
          </Link>
        }
      />

      {message ? <Notice tone={query.closed ? "ok" : "error"}>{message}</Notice> : null}
      {!access ? (
        <Empty
          icon="lock"
          title="Open MediSync from your EHR to review findings."
          action={
            <Link className="au-btn" data-variant="quiet" href="/smart">
              Go to SMART launch
            </Link>
          }
        />
      ) : (
        <>
          <Kpis
            label="Open findings"
            items={[
              { label: "Open", value: open, note: `${closedCount.toLocaleString("en-US")} closed` },
              {
                label: "Errors",
                value: counts.ERROR,
                note: counts.ERROR ? "Fix first" : "None open",
                tone: counts.ERROR ? "blocked" : "verified",
              },
              { label: "Warnings", value: counts.WARNING, note: "Needs a look", tone: "caution" },
              { label: "Info", value: counts.INFO, note: "For awareness" },
            ]}
          />
          {open > 0 ? (
            <div className="au-overview">
              <div className="au-panel au-rise">
                <p className="au-label">Open findings by severity</p>
                <SegmentBar
                  label="Open findings by severity"
                  segments={[
                    { label: "Errors", value: counts.ERROR, tone: "bad" },
                    { label: "Warnings", value: counts.WARNING, tone: "warn" },
                    { label: "Info", value: counts.INFO, tone: "accent" },
                  ]}
                />
                <p className="au-label au-spaced">Where they were raised</p>
                <ul className="au-hbars">
                  {byStage.map(([stage, n], i) => (
                    <li key={stage} data-i={i}>
                      <span className="au-hbar-label">{humanize(stage.toLowerCase())}</span>
                      <Meter value={n} max={byStage[0]![1]} label={humanize(stage.toLowerCase())} />
                      <span className="au-num">{n.toLocaleString("en-US")}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="au-panel au-rise" data-i="1">
                <p className="au-label">Most common findings</p>
                <ul className="au-hbars">
                  {byCode.map(([code, n], i) => (
                    <li key={code} data-i={i}>
                      <span className="au-hbar-label">{humanize(code)}</span>
                      <Meter value={n} max={top} label={humanize(code)} />
                      <span className="au-num">{n.toLocaleString("en-US")}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}

          <div className="au-group">
            <div className="au-group-head">
              <h2 className="au-h2">Findings</h2>
              <SegmentLinks
                label="Filter by severity"
                items={[
                  { href: "/review", label: "All", count: open, on: !active },
                  {
                    href: "/review?severity=ERROR",
                    label: "Errors",
                    count: counts.ERROR,
                    on: active === "ERROR",
                  },
                  {
                    href: "/review?severity=WARNING",
                    label: "Warnings",
                    count: counts.WARNING,
                    on: active === "WARNING",
                  },
                  {
                    href: "/review?severity=INFO",
                    label: "Info",
                    count: counts.INFO,
                    on: active === "INFO",
                  },
                ]}
              />
            </div>
            {!canClose ? (
              <Notice tone="info">
                You can read this queue. Closing an item needs the provider role.
              </Notice>
            ) : null}
            {issues.length === 0 ? (
              <Empty
                icon="review"
                title="No open items in this view."
                action={
                  active ? (
                    <Link className="au-btn" data-variant="quiet" href="/review">
                      Show all findings
                    </Link>
                  ) : undefined
                }
              />
            ) : (
              <FlipGroup
                scope={`review-${active ?? "all"}`}
                layoutKey={issues.map((i) => i.id.slice(0, 8)).join("")}
              >
                <table className="au-cards au-findings" role="table" aria-label="Open findings">
                  <thead className="sr-only" role="rowgroup">
                    <tr role="row">
                      <th scope="col" role="columnheader">
                        Severity
                      </th>
                      <th scope="col" role="columnheader">
                        Finding
                      </th>
                      <th scope="col" role="columnheader">
                        Patient and source
                      </th>
                      {canClose ? (
                        <th scope="col" role="columnheader">
                          Close
                        </th>
                      ) : null}
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {issues.map((issue, i) => (
                      <tr
                        key={issue.id}
                        role="row"
                        className="au-card au-finding au-rise"
                        data-i={Math.min(i, 8)}
                        data-flip={issue.id}
                      >
                        <td role="cell" className="au-finding-sev">
                          <Severity severity={issue.severity} />
                        </td>
                        <td role="cell" className="au-finding-body">
                          <span className="au-row-title">{humanize(issue.code)}</span>
                          <span className="au-text">{issue.message}</span>
                          {issue.path ? <span className="au-code">{issue.path}</span> : null}
                        </td>
                        <td role="cell" className="au-finding-src">
                          <AppIcon name="record" size="sm" />
                          <span>
                            <span className="au-text">{issue.patient?.displayName ? formatDisplayName(issue.patient.displayName) : "—"}</span>
                            <span className="au-sub">
                              {issue.sourceRecord.filename ? formatDisplayNamesInText(issue.sourceRecord.filename) : issue.sourceRecord.format}
                            </span>
                            <span className="au-sub">
                              {issue.stage.toLowerCase()} · {when(issue.createdAt)}
                            </span>
                          </span>
                        </td>
                        {canClose ? (
                          <td role="cell" className="au-finding-act">
                            <form action={closeReviewItem} className="decide au-decide">
                              <input type="hidden" name="issueId" value={issue.id} />
                              {severity.success ? (
                                <input type="hidden" name="severity" value={severity.data} />
                              ) : null}
                              <Submit variant="accept" name="status" value="RESOLVED">
                                Resolve
                              </Submit>
                              <Submit variant="quiet" name="status" value="IGNORED">
                                Ignore
                              </Submit>
                            </form>
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </FlipGroup>
            )}
            {open > issues.length ? (
              <p className="au-sub">
                Showing {issues.length} of {open.toLocaleString("en-US")} open items. Filter by
                severity to narrow the list.
              </p>
            ) : null}
          </div>
        </>
      )}
    </AppShell>
  );
}
