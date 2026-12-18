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
import { LaunchBanner } from "../../smart/banner";
import { WriteBack } from "./write-back";
import { decide, decideBulk, startRun } from "../actions";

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

function RowCell({ row }: { row: ReconRow | null }) {
  if (!row) return <td className="side-empty">Not in this record</td>;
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
    <td>
      <span className="row-name">{row.display}</span>
      <span className="row-meta">{meta.join(" · ")}</span>
      <span className="row-meta mono">{row.resourceType}</span>
    </td>
  );
}

function Flags({ flags }: { flags: RuleFlag[] }) {
  if (flags.length === 0) return <span className="subtle">None</span>;
  return flags.map((f, i) => (
    <span key={i} className={`flag flag-${f.severity}`}>
      <strong>{f.code.replaceAll("_", " ")}</strong> {f.message}
    </span>
  ));
}

function Decision({
  d,
}: {
  d: { action: string; actor: string; decidedAt: Date; note: string | null } | null;
}) {
  if (!d) return <span className="decision">Not reviewed</span>;
  return (
    <span className="decision">
      {d.action === "EDIT" ? "Edited copy saved" : d.action === "ACCEPT" ? "Accepted" : "Rejected"}{" "}
      by {d.actor}, {when(d.decidedAt)}
      {d.note ? ` (${d.note})` : ""}
    </span>
  );
}

function Hidden({ values }: { values: Record<string, string> }) {
  return Object.entries(values).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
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
    <section aria-labelledby="summary">
      <h2 id="summary">Summary</h2>
      <p className="section-lede">
        {responderLabel}
        {run.servedModel ? ` · ${run.servedModel}` : run.model ? ` · ${run.model}` : ""}
        {run.promptVersion ? ` · ${run.promptVersion}` : ""}. A suggestion only: every statement
        cites the records it rests on, and statements that failed the citation or condition check
        are dropped.
      </p>
      {fellBack ? (
        <p className="notice">
          Claude did not answer ({run.aiError}). The rule-built summary is shown instead.
        </p>
      ) : run.aiError ? (
        <p className="notice">The summary could not be produced ({run.aiError}).</p>
      ) : null}
      {groups.map((g) => (
        <div key={g.label}>
          <h3>{g.label}</h3>
          <ul className="claims">
            {g.claims.map((c) => (
              <li key={c.id} className="claim" id={`claim-${c.ordinal}`}>
                <p>{c.text}</p>
                <p>
                  {c.citedAliases.map((a, i) => (
                    <a key={a} className="cite" href={`#item-${itemOf.get(c.sourceIds[i]!) ?? ""}`}>
                      {a}
                    </a>
                  ))}
                </p>
                <Decision d={c.decision} />
                {canDecide ? (
                  <form action={decide} className="decide">
                    <Hidden
                      values={{
                        patientId,
                        runId: run.id,
                        claimId: c.id,
                        anchor: `claim-${c.ordinal}`,
                      }}
                    />
                    <button name="action" value="ACCEPT">
                      Accept
                    </button>
                    <button name="action" value="REJECT">
                      Reject
                    </button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {dropped.length > 0 ? (
        <details className="source">
          <summary>
            <span className="name">{dropped.length} dropped statement(s)</span>
          </summary>
          <ul>
            {dropped.map((c) => (
              <li key={c.id}>
                {c.text} <span className="mono subtle">({c.problems.join(", ")})</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function CategoryTable({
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
  return (
    <section aria-labelledby={`cat-${category}`}>
      <h2 id={`cat-${category}`}>{CATEGORY_LABEL[category]}</h2>
      <p className="section-lede">{counts}</p>
      {canDecide && items.some((it) => it.match === "NEW") ? (
        <form action={decideBulk} className="decide">
          <Hidden values={{ patientId, runId: run.id, category }} />
          <button name="action" value="ACCEPT">
            Accept all new
          </button>
          <button name="action" value="REJECT">
            Reject all new
          </button>
        </form>
      ) : null}
      <div className="table-scroll">
        <table className="ledger recon">
          <thead>
            <tr>
              <th scope="col">{current}</th>
              <th scope="col">Incoming (outside record)</th>
              <th scope="col">Flags</th>
              <th scope="col">Decision</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id} id={`item-${it.ordinal}`}>
                <RowCell row={it.current} />
                <RowCell row={it.incoming} />
                <td>
                  <span className="decision">{clinicianLabel(it)}</span>
                  <Flags flags={it.flags} />
                </td>
                <td>
                  <Decision d={it.decision} />
                  {canDecide ? (
                    <form action={decide} className="decide">
                      <Hidden
                        values={{
                          patientId,
                          runId: run.id,
                          itemId: it.id,
                          anchor: `item-${it.ordinal}`,
                        }}
                      />
                      <button name="action" value="ACCEPT">
                        Accept
                      </button>
                      <button name="action" value="REJECT">
                        Reject
                      </button>
                      <Link
                        className="button-quiet"
                        href={`/reconcile/${patientId}/items/${it.id}`}
                      >
                        Edit
                      </Link>
                    </form>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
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

  return (
    <main className="page">
      <header className="masthead">
        <div className="masthead-row">
          <p className="eyebrow">
            {session ? (
              <Link href="/smart">MediSync · SMART launch</Link>
            ) : (
              <Link href="/reconcile">MediSync · Phase 4 reconciliation</Link>
            )}
          </p>
          <span className="pill pill-synthetic">Synthetic data · Synthea</span>
        </div>
        <h1>{patient.displayName ?? "Patient"}</h1>
        {session ? (
          <LaunchBanner session={session} name={patient.displayName} role={access.role} />
        ) : null}
        <p className="lede">
          {session
            ? "The current chart is what the EHR returned at launch. Incoming is the synthetic outside C-CDA picked on the launch page."
            : "The current chart is this patient\u2019s FHIR bundle as it stood on the cutoff date. Incoming is the C-CDA from the outside organization."}{" "}
          Accept takes the incoming version, reject keeps the chart, and edit saves a
          provider-authored copy. Commit sends accepted lines to the EHR when this launch can write
          them. Otherwise they stay in the export package. Decisions are recorded and audited.
        </p>
        <ol className="steps" aria-label="Reconciliation steps">
          <li className={run ? "step" : "step step-on"}>1. Read the summary</li>
          <li className={run && !sent ? "step step-on" : "step"}>
            2. Accept, reject, or edit each line
          </li>
          <li className={sent ? "step step-on" : "step"}>3. Commit accepted lines</li>
        </ol>
        {run ? (
          <p className="fine">
            Cutoff {day(run.cutoff.toISOString())} · run {when(run.createdAt)} by {run.requestedBy}{" "}
            · {run.rulesVersion}
          </p>
        ) : null}
        {canDecide ? (
          <form action={startRun}>
            <input type="hidden" name="patientId" value={patientId} />
            <button className="button" type="submit">
              {run ? "Run reconciliation again" : "Run reconciliation"}
            </button>
          </form>
        ) : (
          <p className="fine">
            You can read this reconciliation. Running it and recording decisions needs the provider
            role.
          </p>
        )}
      </header>
      {sent ? <p className="sent">{sent}</p> : null}
      {error ? <p className="notice">{error}</p> : null}
      {run ? (
        <>
          <Summary run={run} patientId={patientId} canDecide={canDecide} />
          {CATEGORIES.map((c) => (
            <CategoryTable
              key={c}
              run={run}
              category={c}
              patientId={patientId}
              canDecide={canDecide}
            />
          ))}
          {session && canDecide ? (
            <WriteBack session={session} runId={run.id} patientId={patientId} />
          ) : null}
        </>
      ) : (
        <p>No reconciliation has been run for this patient yet.</p>
      )}
    </main>
  );
}
