import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { CATEGORIES, clinicianLabel, type Category, type RuleFlag } from "@/reconcile/build";
import { day, type ReconRow } from "@/reconcile/rows";
import { loadRunView, type RunView } from "@/reconcile/run";
import { allows, Role } from "@/security/roles";
import { patientAccess } from "@/smart/next";
import { AppIcon } from "../../app-icons";
import { GuidedList, PendingSkeleton, Submit } from "../../app-motion";
import {
  AppShell,
  Empty,
  Group,
  humanize,
  Kpis,
  Meter,
  Notice,
  PageHead,
  Pipeline,
  Ring,
  SegmentBar,
  severityTone,
  type Segment,
} from "../../app-shell";
import { StatusPill, type StatusTone } from "../../site-icons";
import { LaunchBanner } from "../../smart/banner";
import { WriteBack } from "./write-back";
import { decide, decideBulk, startRun } from "../actions";
import { formatDisplayName } from "@/lib/display-name";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "MediSync Reconcile" };

const CATEGORY_LABEL: Record<Category, string> = {
  PROBLEM: "Problems",
  MEDICATION: "Medications",
  ALLERGY: "Allergies",
  IMMUNIZATION: "Immunizations",
  NOTE: "Notes and documents",
  PMH: "Past medical history",
};
const TOPIC_LABEL: Record<string, string> = {
  active_problem: "Active problems",
  medication: "Medications",
  allergy: "Allergies",
  past_history: "Past history",
};
const RESPONDER_LABEL: Record<string, string> = {
  anthropic: "Claude",
  replay: "Recorded Claude response",
  template: "Rule-built summary (no API key configured; the Claude summary is optional)",
};

const when = (d: Date) => d.toISOString().replace("T", " ").slice(0, 16) + " UTC";

const MATCH_TONE: Record<string, StatusTone> = {
  Conflicting: "blocked",
  New: "neutral",
  Duplicate: "verified",
  Discontinued: "caution",
  "Only in current chart": "neutral",
};

function RowCell({ row, side }: { row: ReconRow | null; side: "current" | "incoming" }) {
  const tag = side === "current" ? "Current chart" : "Incoming";
  if (!row)
    return (
      <td role="cell" className="au-side" data-side={side} data-empty="true">
        <span className="au-label" aria-hidden="true">
          {tag}
        </span>
        <span className="au-sub">Not in this record</span>
      </td>
    );
  const reactions = row.reactions
    .map((r) => (r.severity ? `${r.manifestation} (${r.severity})` : r.manifestation))
    .join("; ");
  const meta = [
    row.status && `${row.status}${row.asOfCutoff ? " at cutoff" : ""}`,
    row.start && `${row.family === "medication" ? "start" : "onset"} ${day(row.start)}`,
    row.end && `end ${day(row.end)}`,
    row.dose && `dose ${row.dose}`,
    row.dosageText,
    row.criticality && `criticality ${row.criticality}`,
    reactions && `reaction: ${reactions}`,
  ].filter(Boolean);
  return (
    <td role="cell" className="au-side" data-side={side}>
      <span className="au-side-head">
        <span className="au-label" aria-hidden="true">
          {tag}
        </span>
        <span className="au-code">{row.resourceType}</span>
      </span>
      <span className="au-row-title">{row.display}</span>
      {meta.length ? <span className="au-sub">{meta.join(" · ")}</span> : null}
    </td>
  );
}

function Flags({ flags }: { flags: RuleFlag[] }) {
  if (flags.length === 0) return null;
  return (
    <ul className="au-flags">
      {flags.map((f, i) => (
        <li key={i} className="au-flag" data-tone={severityTone(f.severity)}>
          <span className="au-dot" data-tone={severityTone(f.severity)} aria-hidden="true" />
          <span>
            <strong>{humanize(f.code)}</strong> {f.message}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Decision({
  d,
}: {
  d: { action: string; actor: string; decidedAt: Date; note: string | null } | null;
}) {
  if (!d) return <span className="au-decision">Not reviewed</span>;
  return (
    <span className="au-decision" data-action={d.action}>
      {d.action === "EDIT" ? "Edited copy saved" : d.action === "ACCEPT" ? "Accepted" : "Rejected"}{" "}
      by {d.actor}, {when(d.decidedAt)}
      {d.note ? ` (${d.note})` : ""}
    </span>
  );
}

function Hidden({ values }: { values: Record<string, string> }) {
  return Object.entries(values).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
}

function Choice({ action }: { action?: string }) {
  return (
    <>
      <Submit variant="accept" name="action" value="ACCEPT" current={action === "ACCEPT"}>
        Accept
      </Submit>
      <Submit variant="reject" name="action" value="REJECT" current={action === "REJECT"}>
        Reject
      </Submit>
    </>
  );
}

function Summary({
  run,
  patientId,
  canDecide,
}: {
  run: RunView;
  patientId: string;
  canDecide: boolean;
}) {
  const itemOf = new Map(
    run.items.flatMap((it) =>
      [it.currentId, it.incomingId].flatMap((id) => (id ? [[id, it.ordinal]] : [])),
    ),
  );
  const valid = run.claims.filter((c) => c.valid);
  const dropped = run.claims.filter((c) => !c.valid);
  const fellBack = run.responder === "template" && run.aiError !== null && run.aiStatus === "ok";
  const responderLabel = fellBack
    ? "Rule-built summary (Claude was unavailable)"
    : (RESPONDER_LABEL[run.responder] ?? run.responder);
  const groups = [
    ...Object.keys(TOPIC_LABEL).map((t) => ({
      label: TOPIC_LABEL[t]!,
      claims: valid.filter((c) => c.kind === "SUMMARY" && c.topic === t),
    })),
    {
      label: "AI flags (suggestions, beyond the rules)",
      claims: valid.filter((c) => c.kind === "FLAG"),
    },
  ].filter((g) => g.claims.length > 0);
  return (
    <section className="au-summary" aria-labelledby="summary">
      <div className="au-summary-head">
        <AppIcon name="sidebar" />
        <h2 id="summary" className="au-h2">
          Summary
        </h2>
        <span className="au-count">{valid.length} cited</span>
      </div>
      <p className="au-sub">
        {responderLabel}
        {run.servedModel ? ` · ${run.servedModel}` : run.model ? ` · ${run.model}` : ""}
        {run.promptVersion ? ` · ${run.promptVersion}` : ""}. A suggestion only: every statement
        cites the records it rests on, and statements that failed the citation or condition check
        are dropped.
      </p>
      {fellBack ? (
        <Notice>
          Claude did not answer ({run.aiError}). The rule-built summary is shown instead.
        </Notice>
      ) : run.aiError ? (
        <Notice>The summary could not be produced ({run.aiError}).</Notice>
      ) : null}
      {groups.length === 0 ? <p className="au-sub">No cited statements for this run.</p> : null}
      <div className="au-summary-scroll" tabIndex={0} role="region" aria-label="Cited statements">
        {groups.map((g) => (
          <div key={g.label} className="au-claims-group">
            <h3 className="au-h3">{g.label}</h3>
            <ul className="au-claims">
              {g.claims.map((c) => (
                <li
                  key={c.id}
                  className="claim au-claim"
                  id={`claim-${c.ordinal}`}
                  data-decided={c.decision ? "true" : "false"}
                >
                  <p className="au-text">{c.text}</p>
                  <p className="au-cites">
                    {c.citedAliases.map((a, i) => (
                      <a
                        key={a}
                        className="cite"
                        href={`#item-${itemOf.get(c.sourceIds[i]!) ?? ""}`}
                      >
                        {a}
                      </a>
                    ))}
                  </p>
                  {c.decision ? <Decision d={c.decision} /> : null}
                  {canDecide ? (
                    <form action={decide} className="decide au-decide">
                      <Hidden
                        values={{
                          patientId,
                          runId: run.id,
                          claimId: c.id,
                          anchor: `claim-${c.ordinal}`,
                        }}
                      />
                      <Choice action={c.decision?.action} />
                    </form>
                  ) : c.decision ? null : (
                    <Decision d={null} />
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {dropped.length > 0 ? (
        <details className="au-details">
          <summary>{dropped.length} dropped statement(s)</summary>
          <ul>
            {dropped.map((c) => (
              <li key={c.id}>
                {c.text} <span className="au-code">({c.problems.join(", ")})</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function CategoryCards({
  run,
  category,
  patientId,
  canDecide,
}: {
  run: RunView;
  category: Category;
  patientId: string;
  canDecide: boolean;
}) {
  const items = run.items.filter((it) => it.category === category);
  if (items.length === 0) return null;
  const current = run.currentSourceRecordId
    ? "Current chart (EHR, at launch)"
    : "Current chart (as of cutoff)";
  const counts = Object.entries(
    items.reduce<Record<string, number>>((m, it) => {
      const label = clinicianLabel(it);
      m[label] = (m[label] ?? 0) + 1;
      return m;
    }, {}),
  )
    .map(([m, n]) => `${n} ${m.toLowerCase()}`)
    .join(" · ");
  const done = items.filter((it) => it.decision).length;
  return (
    <Group
      id={`cat-${category}`}
      title={CATEGORY_LABEL[category]}
      lede={counts}
      className="au-category"
      aside={
        <div className="au-group-tools">
          <span className="au-mini">
            <span className="au-count">
              {done}/{items.length}
            </span>
            <Meter value={done} max={items.length} label={`${CATEGORY_LABEL[category]} reviewed`} />
          </span>
          {canDecide && items.some((it) => it.match === "NEW") ? (
            <form action={decideBulk} className="decide au-decide">
              <Hidden values={{ patientId, runId: run.id, category }} />
              <Submit variant="quiet" name="action" value="ACCEPT">
                Accept all new
              </Submit>
              <Submit variant="quiet" name="action" value="REJECT">
                Reject all new
              </Submit>
            </form>
          ) : null}
        </div>
      }
    >
      <table className="au-cards au-recon" role="table" aria-labelledby={`cat-${category}`}>
        <thead role="rowgroup" className="au-recon-head">
          <tr role="row">
            <th scope="col" role="columnheader">
              {current}
            </th>
            <th scope="col" role="columnheader">
              Incoming (outside record)
            </th>
            <th scope="col" role="columnheader" className="sr-only">
              Flags
            </th>
            <th scope="col" role="columnheader" className="sr-only">
              Decision
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {items.map((it, i) => {
            const label = clinicianLabel(it);
            const flagged = it.flags.some((f) => f.severity !== "info") || it.match === "CHANGED";
            return (
              <tr
                key={it.id}
                role="row"
                id={`item-${it.ordinal}`}
                className="au-card au-item au-rise"
                data-i={Math.min(i, 6)}
                data-flip={it.id}
                data-state={it.decision ? "done" : "open"}
                data-flagged={flagged ? "true" : "false"}
                data-action={it.decision?.action}
              >
                <RowCell row={it.current} side="current" />
                <RowCell row={it.incoming} side="incoming" />
                <td role="cell" className="au-item-flags">
                  <StatusPill tone={MATCH_TONE[label] ?? "neutral"}>{label}</StatusPill>
                  <Flags flags={it.flags} />
                </td>
                <td role="cell" className="au-item-foot">
                  <Decision d={it.decision} />
                  {canDecide ? (
                    <form action={decide} className="decide au-decide">
                      <Hidden
                        values={{
                          patientId,
                          runId: run.id,
                          itemId: it.id,
                          anchor: `item-${it.ordinal}`,
                        }}
                      />
                      <Choice action={it.decision?.action} />
                      <Link
                        className="au-btn"
                        data-variant="ghost"
                        href={`/reconcile/${patientId}/items/${it.id}`}
                      >
                        Edit
                      </Link>
                    </form>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Group>
  );
}

export default async function ReconcilePage({
  params,
  searchParams,
}: {
  params: Promise<{ patientId: string }>;
  searchParams: Promise<{ error?: string; sent?: string }>;
}) {
  const { patientId } = await params;
  const { error, sent } = await searchParams;
  if (!z.uuid().safeParse(patientId).success) notFound();
  const db = getDb();
  const patient = await db.patient.findUnique({ where: { id: patientId } });
  if (!patient) notFound();
  // A launched patient opens only inside its own launch (SMART patient context).
  const access = await patientAccess(patient);
  if (!access) notFound();
  const { session } = access;
  const canDecide = allows(access.role, Role.PROVIDER);
  const run = await loadRunView(db, { patientId, actor: access.actor });

  const items = run?.items ?? [];
  const done = items.filter((it) => it.decision).length;
  const open = items.length - done;
  const nextOpen = items.find((it) => !it.decision);
  const flaggedCount = items.filter(
    (it) => it.flags.some((f) => f.severity !== "info") || it.match === "CHANGED",
  ).length;
  const byMatch = (m: string) => items.filter((it) => it.match === m).length;
  const mix: Segment[] = [
    { label: "Conflicting", value: byMatch("CHANGED"), tone: "bad" },
    { label: "New", value: byMatch("NEW"), tone: "accent" },
    { label: "Duplicate", value: byMatch("SAME"), tone: "mid" },
    { label: "Chart only", value: byMatch("CURRENT_ONLY"), tone: "soft" },
  ];
  const cats = CATEGORIES.map((c) => ({ c, list: items.filter((it) => it.category === c) })).filter(
    (x) => x.list.length > 0,
  );
  const allDone = items.length > 0 && open === 0;
  const layoutKey = items.map((it) => it.decision?.action[0] ?? "-").join("");

  return (
    <AppShell
      route={session ? "smart" : "reconcile"}
      rail={
        run
          ? {
              title: "In this chart",
              items: [
                {
                  href: "#summary",
                  label: "Summary",
                  count: run.claims.filter((c) => c.valid).length,
                },
                ...cats.map(({ c, list }) => ({
                  href: `#cat-${c}`,
                  label: CATEGORY_LABEL[c],
                  count: list.length,
                  tone: (list.every((it) => it.decision) ? "verified" : "neutral") as StatusTone,
                })),
              ],
            }
          : undefined
      }
      railFoot={
        run ? (
          <>
            <p className="au-label">Review progress</p>
            <p className="au-foot-value">
              {done}
              <span> / {items.length}</span>
            </p>
            <Meter value={done} max={items.length} label="Lines reviewed" />
          </>
        ) : undefined
      }
    >
      <PageHead
        back={
          session
            ? { href: "/smart", label: "SMART launch" }
            : { href: "/reconcile", label: "All patients" }
        }
        title={patient.displayName ? formatDisplayName(patient.displayName) : "Patient"}
        lede={
          session
            ? "The current chart is what the EHR returned at launch. Incoming is the synthetic outside C-CDA picked on the launch page."
            : "The current chart is this patient\u2019s FHIR bundle as it stood on the cutoff date. Incoming is the C-CDA from the outside organization."
        }
        meta={
          <>
            <StatusPill tone="neutral">Synthetic data · Synthea</StatusPill>
            {run ? (
              <span className="au-sub">
                Cutoff {day(run.cutoff.toISOString())} · run {when(run.createdAt)} by{" "}
                {run.requestedBy} · {run.rulesVersion}
              </span>
            ) : null}
          </>
        }
        actions={
          <>
            {canDecide ? (
              <form action={startRun} className="au-run-form">
                <input type="hidden" name="patientId" value={patientId} />
                <Submit variant={run ? "quiet" : "primary"}>
                  {run ? "Run reconciliation again" : "Run reconciliation"}
                </Submit>
                <PendingSkeleton label="Comparing the two charts…" />
              </form>
            ) : null}
            {run && canDecide && nextOpen ? (
              <a className="au-btn" data-variant="primary" href={`#item-${nextOpen.ordinal}`}>
                Next open line
              </a>
            ) : null}
          </>
        }
      />
      {session ? (
        <LaunchBanner session={session} name={patient.displayName} role={access.role} />
      ) : null}
      {!canDecide ? (
        <Notice tone="info">
          You can read this reconciliation. Running it and recording decisions needs the provider
          role.
        </Notice>
      ) : null}
      {sent ? <Notice tone="ok">{sent}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
      <Pipeline
        label="Reconciliation steps"
        steps={[
          { label: "Read the summary", state: run ? "done" : "active" },
          {
            label: "Accept, reject, or edit each line",
            detail: run ? `${open} left` : undefined,
            state: !run ? "todo" : allDone || sent ? "done" : "active",
          },
          { label: "Commit accepted lines", state: sent ? "done" : allDone ? "active" : "todo" },
        ]}
      />
      {run ? (
        <>
          <div className="au-runhead">
            <div className="au-progress au-rise">
              <Ring value={done} max={items.length} label="Review progress" />
              <div className="au-progress-body">
                <p className="au-progress-title">
                  {allDone ? "Every line is reviewed" : `${done} of ${items.length} lines reviewed`}
                </p>
                <SegmentBar label="Lines by match type" segments={mix} />
              </div>
            </div>
            <Kpis
              label="Run totals"
              items={[
                {
                  label: "Need a closer look",
                  value: flaggedCount,
                  bars: cats.map(
                    (x) =>
                      x.list.filter(
                        (it) =>
                          it.flags.some((f) => f.severity !== "info") || it.match === "CHANGED",
                      ).length,
                  ),
                  note: "Conflicts and rule flags",
                  tone: flaggedCount ? "blocked" : "verified",
                },
                {
                  label: "New to chart",
                  value: byMatch("NEW"),
                  bars: cats.map((x) => x.list.filter((it) => it.match === "NEW").length),
                  note: "Only in the outside record",
                },
              ]}
            />
          </div>
          <p className="au-sub au-howto">
            Accept takes the incoming version, reject keeps the chart, and edit saves a
            provider-authored copy. Commit sends accepted lines to the EHR when this launch can
            write them. Otherwise they stay in the export package. Decisions are recorded and
            audited.
          </p>
          <div className="au-split">
            <Summary run={run} patientId={patientId} canDecide={canDecide} />
            <GuidedList
              scope={`run-${run.id}`}
              layoutKey={layoutKey}
              filters={[
                { id: "all", label: "All", count: items.length },
                { id: "open", label: "Open", count: open },
                { id: "flagged", label: "Flagged", count: flaggedCount },
                { id: "done", label: "Reviewed", count: done },
              ]}
            >
              {CATEGORIES.map((c) => (
                <CategoryCards
                  key={c}
                  run={run}
                  category={c}
                  patientId={patientId}
                  canDecide={canDecide}
                />
              ))}
            </GuidedList>
          </div>
          {session && canDecide ? (
            <WriteBack session={session} runId={run.id} patientId={patientId} />
          ) : null}
        </>
      ) : (
        <Empty icon="reconcile" title="No reconciliation has been run for this patient yet." />
      )}
    </AppShell>
  );
}
