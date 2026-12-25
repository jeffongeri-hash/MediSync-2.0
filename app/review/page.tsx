import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { getDb } from "@/db";
import { workspaceAccess } from "@/intake/access";
import { allows, Role } from "@/security/roles";
import { closeReviewItem } from "./actions";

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

  return (
    <main className="page">
      <header className="masthead">
        <p className="eyebrow">MediSync · review queue</p>
        <h1>Review queue</h1>
        <p className="lede">
          Codes and sections MediSync could not map, and validation findings from ingest. Nothing
          here is dropped. A provider marks an item resolved when it is handled, or ignored when it
          should not be raised again. <Link href="/intake">Upload an outside record</Link>.
        </p>
      </header>

      {message ? <p className={query.closed ? "sent" : "notice"}>{message}</p> : null}
      {!access ? (
        <p>Open MediSync from your EHR to review findings.</p>
      ) : (
        <>
          <ol className="stats" aria-label="Open findings">
            <li className="stat">
              <span className="stat-value">{open.toLocaleString("en-US")}</span>
              <span className="stat-label">Open</span>
            </li>
            <li className="stat stat-warn">
              <span className="stat-value">{counts.ERROR.toLocaleString("en-US")}</span>
              <span className="stat-label">Errors</span>
            </li>
            <li className="stat">
              <span className="stat-value">{counts.WARNING.toLocaleString("en-US")}</span>
              <span className="stat-label">Warnings</span>
            </li>
            <li className="stat stat-metric">
              <span className="stat-value">{counts.INFO.toLocaleString("en-US")}</span>
              <span className="stat-label">Info</span>
            </li>
          </ol>
          <nav className="filters" aria-label="Filter by severity">
            <Link href="/review" aria-current={severity.success ? undefined : "page"}>
              All
            </Link>
            <Link
              href="/review?severity=ERROR"
              aria-current={severity.success && severity.data === "ERROR" ? "page" : undefined}
            >
              Errors
            </Link>
            <Link
              href="/review?severity=WARNING"
              aria-current={severity.success && severity.data === "WARNING" ? "page" : undefined}
            >
              Warnings
            </Link>
            <Link
              href="/review?severity=INFO"
              aria-current={severity.success && severity.data === "INFO" ? "page" : undefined}
            >
              Info
            </Link>
          </nav>
          {!canClose ? (
            <p className="notice">
              You can read this queue. Closing an item needs the provider role.
            </p>
          ) : null}
          {issues.length === 0 ? (
            <p className="section-lede">No open items in this view.</p>
          ) : (
            <div className="table-scroll">
              <table className="ledger">
                <thead>
                  <tr>
                    <th scope="col">Severity</th>
                    <th scope="col">Finding</th>
                    <th scope="col">Patient</th>
                    <th scope="col">Source</th>
                    {canClose ? <th scope="col">Close</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {issues.map((issue) => (
                    <tr key={issue.id}>
                      <td>
                        <span className={`pill pill-sev pill-sev-${issue.severity.toLowerCase()}`}>
                          {issue.severity}
                        </span>
                      </td>
                      <td className="wrap">
                        <span className="mono">{issue.code}</span> {issue.message}
                        {issue.path ? <span className="fine"> {issue.path}</span> : null}
                        <span className="fine">
                          {" "}
                          · {issue.stage} · {when(issue.createdAt)}
                        </span>
                      </td>
                      <td>{issue.patient?.displayName ?? "—"}</td>
                      <td>{issue.sourceRecord.filename ?? issue.sourceRecord.format}</td>
                      {canClose ? (
                        <td>
                          <form action={closeReviewItem} className="decide">
                            <input type="hidden" name="issueId" value={issue.id} />
                            {severity.success ? (
                              <input type="hidden" name="severity" value={severity.data} />
                            ) : null}
                            <button name="status" value="RESOLVED">
                              Resolve
                            </button>
                            <button name="status" value="IGNORED">
                              Ignore
                            </button>
                          </form>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {open > issues.length ? (
            <p className="fine">
              Showing {issues.length} of {open.toLocaleString("en-US")} open items. Filter by
              severity to narrow the list.
            </p>
          ) : null}
        </>
      )}
    </main>
  );
}
