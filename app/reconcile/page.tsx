import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { recordAudit } from "@/audit";
import { getDb } from "@/db";
import { SYNTHEA_SOURCE } from "@/ingest/seed";
import { RECONCILE_SOURCE } from "@/reconcile/run";
import { DEMO_COOKIE, demoIdentity } from "@/security/access";
import { allows, demoMode, Role } from "@/security/roles";
import { AppIcon } from "../app-icons";
import { Submit } from "../app-motion";
import {
  AppShell,
  Bars,
  Empty,
  Kpis,
  Meter,
  PageHead,
  plural,
  SegmentBar,
  type Segment,
} from "../app-shell";
import { StatusPill } from "../site-icons";
import { startRun } from "./actions";
import { formatDisplayName } from "@/lib/display-name";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "MediSync Reconcile" };

const when = (d: Date) => d.toISOString().replace("T", " ").slice(0, 16) + " UTC";

export default async function ReconcileIndex() {
  // The seeded patients are demo data, listed in demo mode only.
  if (!demoMode()) notFound();
  const db = getDb();
  const who = demoIdentity((await cookies()).get(DEMO_COOKIE)?.value);
  const canRun = allows(who.role, Role.PROVIDER);
  // Seeded patients only: a patient read through a SMART launch opens from that launch (/smart), never from a list.
  const patients = await db.patient.findMany({
    where: { sourceSystem: SYNTHEA_SOURCE },
    orderBy: { displayName: "asc" },
    select: {
      id: true,
      displayName: true,
      birthDate: true,
      gender: true,
      reconciliationRuns: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          id: true,
          createdAt: true,
          responder: true,
          summary: true,
          _count: { select: { decisions: true, items: true } },
          decisions: {
            where: { itemId: { not: null } },
            distinct: ["itemId"],
            select: { itemId: true },
          },
        },
      },
    },
  });
  await recordAudit(
    db,
    patients.map((p) => ({
      actor: who.actor,
      action: "READ" as const,
      patientId: p.id,
      entityType: "Patient",
      entityId: p.id,
      source: RECONCILE_SOURCE,
    })),
  );

  const chartTypes = [
    "Condition",
    "MedicationRequest",
    "AllergyIntolerance",
    "Immunization",
    "DocumentReference",
    "Encounter",
  ];
  const chart = await db.canonicalResource.groupBy({
    by: ["patientId", "resourceType"],
    where: { patientId: { in: patients.map((p) => p.id) }, resourceType: { in: chartTypes } },
    _count: { _all: true },
  });
  const rows = patients.map((p) => {
    const shape = chartTypes.map(
      (t) => chart.find((c) => c.patientId === p.id && c.resourceType === t)?._count._all ?? 0,
    );
    const run = p.reconciliationRuns[0];
    const summary = (run?.summary ?? {}) as {
      flags?: Record<string, number>;
      items?: Record<string, number>;
    };
    const flags = Object.values(summary.flags ?? {}).reduce((a, b) => a + b, 0);
    const mix = { CHANGED: 0, NEW: 0, SAME: 0, CURRENT_ONLY: 0 } as Record<string, number>;
    for (const [k, n] of Object.entries(summary.items ?? {})) {
      const m = k.split("/")[1] ?? "";
      if (m in mix) mix[m]! += n;
    }
    return {
      p,
      run,
      flags,
      mix,
      shape,
      decided: run?.decisions.length ?? 0,
      items: run?._count.items ?? 0,
    };
  });
  const ran = rows.filter((r) => r.run);
  const sum = (f: (r: (typeof rows)[number]) => number) => ran.reduce((a, r) => a + f(r), 0);
  const segments = (m: Record<string, number>): Segment[] => [
    { label: "Conflicting", value: m.CHANGED!, tone: "bad" },
    { label: "New", value: m.NEW!, tone: "accent" },
    { label: "Duplicate", value: m.SAME!, tone: "mid" },
    { label: "Chart only", value: m.CURRENT_ONLY!, tone: "soft" },
  ];
  const allMix = Object.fromEntries(
    ["CHANGED", "NEW", "SAME", "CURRENT_ONLY"].map((k) => [k, sum((r) => r.mix[k]!)]),
  );
  const next = rows.find((r) => !r.run) ?? rows.find((r) => r.decided < r.items);

  return (
    <AppShell
      route="reconcile"
      railFoot={
        <>
          <p className="au-label">Patients reconciled</p>
          <p className="au-foot-value">
            {ran.length}
            <span> / {rows.length}</span>
          </p>
          <Meter value={ran.length} max={rows.length} label="Patients reconciled" />
        </>
      }
    >
      <PageHead
        title="Reconcile outside records"
        lede="Each outside C-CDA is compared with the chart as it stood twelve months before the latest encounter. Rules flag conflicts and duplicates, and a provider decides each line."
        meta={<StatusPill tone="neutral">Synthetic data · Synthea</StatusPill>}
        actions={
          next ? (
            <Link className="au-btn" data-variant="primary" href={`/reconcile/${next.p.id}`}>
              {next.run ? "Continue review" : "Open next patient"}
            </Link>
          ) : null
        }
      />

      {rows.length === 0 ? (
        <Empty icon="reconcile" title="No patients to reconcile yet." />
      ) : (
        <>
          <Kpis
            label="Reconciliation totals"
            items={[
              {
                label: "Patients",
                value: rows.length,
                note: `${rows.length - ran.length} not run yet`,
              },
              {
                label: "Lines compared",
                value: sum((r) => r.items),
                bars: ran.map((r) => r.items),
                note: "Latest runs",
              },
              {
                label: "Flags",
                value: sum((r) => r.flags),
                bars: ran.map((r) => r.flags),
                note: "Raised by rules",
                tone: "caution",
              },
              {
                label: "Lines decided",
                value: sum((r) => r.decided),
                note: "Recorded and audited",
                tone: "verified",
              },
            ]}
          />
          {ran.length > 0 ? (
            <div className="au-panel">
              <p className="au-label">What the latest runs found</p>
              <SegmentBar
                label="Lines by match type across the latest runs"
                segments={segments(allMix)}
              />
            </div>
          ) : null}

          <table className="au-cards" data-cols="2" role="table" aria-label="Patients">
            <thead className="sr-only" role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">
                  Patient
                </th>
                <th scope="col" role="columnheader">
                  Latest run
                </th>
                <th scope="col" role="columnheader">
                  Action
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.map(({ p, run, flags, mix, shape, decided, items }, i) => (
                <tr
                  key={p.id}
                  role="row"
                  className="au-card au-patient au-rise"
                  data-i={Math.min(i, 8)}
                >
                  <th scope="row" role="rowheader" className="au-patient-name">
                    <AppIcon name="record" />
                    <Link className="au-row-title" href={`/reconcile/${p.id}`}>
                      {p.displayName ? formatDisplayName(p.displayName) : p.id}
                    </Link>
                  </th>
                  <td role="cell" className="au-patient-body">
                    {run ? (
                      <>
                        <div className="au-inline">
                          <StatusPill tone={flags ? "caution" : "verified"}>
                            {flags} {flags === 1 ? "flag" : "flags"}
                          </StatusPill>
                          <span className="au-sub">
                            {decided} of {items} lines decided
                          </span>
                        </div>
                        <SegmentBar
                          label={`Lines by match type for ${p.displayName ? formatDisplayName(p.displayName) : "this patient"}`}
                          segments={segments(mix)}
                        />
                        <p className="au-sub">
                          {when(run.createdAt)} · {run.responder} ·{" "}
                          {plural(run._count.decisions, "decision")} logged
                        </p>
                      </>
                    ) : (
                      <div className="au-patient-chart">
                        <Bars values={shape} />
                        <p className="au-sub">
                          None yet ·{" "}
                          {plural(
                            shape.reduce((a, b) => a + b, 0),
                            "clinical record",
                          )}{" "}
                          on file
                          {p.birthDate ? ` · born ${p.birthDate.getUTCFullYear()}` : ""}
                          {p.gender ? ` · ${p.gender}` : ""}
                        </p>
                      </div>
                    )}
                  </td>
                  <td role="cell" className="au-patient-actions">
                    <Link
                      className="au-link"
                      href={`/reconcile/${p.id}`}
                      aria-label={`Open ${p.displayName ? formatDisplayName(p.displayName) : "patient"}`}
                    >
                      Open
                    </Link>
                    {canRun ? (
                      <form action={startRun}>
                        <input type="hidden" name="patientId" value={p.id} />
                        <Submit variant="quiet">{run ? "Run again" : "Run"}</Submit>
                      </form>
                    ) : (
                      <span className="au-sub">View only</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <p className="au-sub">
        Decisions are recorded and audited. Nothing is written to the chart in this phase.
      </p>
    </AppShell>
  );
}
