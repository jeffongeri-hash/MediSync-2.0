// The transfer section of /demo (Phase 7): pick a patient, run a dry run, read what would be kept, changed or lost,
// then approve it and send the US Core bundle to a receiving EHR. The receiving EHRs are loopback test servers named
// in TRANSFER_TARGETS; no real EHR is ever sent to.
import { z } from "zod";
import type { Db } from "@/db";
import { transferTargets, TransferTargetError, type Delivery } from "@/export/deliver";
import { FlowArrow } from "../brand";
import { approveAndSend, startDryRun } from "./actions";
import { PendingProbe, SubmitButton, TransferPipeline, TransferProgressProvider } from "./progress";
import { formatDisplayName } from "@/lib/display-name";

type TypeRow = {
  type: string;
  selected: number;
  exported: number;
  kept: number;
  changed: number;
  lost: number;
  excluded?: number;
  completeness: number;
};
const JOB = {
  id: true,
  patientId: true,
  status: true,
  dryRun: true,
  targetProfile: true,
  completeness: true,
  resourcesSelected: true,
  resourcesExported: true,
  resourcesExcluded: true,
  bundleSha256: true,
  startedAt: true,
  finishedAt: true,
  summary: true,
  report: true,
  error: true,
  target: true,
  deliveredAt: true,
  delivery: true,
  approvedJobId: true,
  patient: { select: { displayName: true, sourceSystem: true } },
} as const;

const pct = (n: number | null) => (n === null ? "–" : `${(n * 100).toFixed(1)}%`);
function completenessBadge(n: number): string {
  if (n >= 0.995) return "badge badge-full";
  if (n >= 0.9) return "badge badge-high";
  return "badge badge-low";
}
function outcomeSummary(d: Delivery): string | null {
  const rows = d.outcomes ?? [];
  if (!rows.length) return null;
  const count = (
    result: "created" | "skipped-duplicate" | "failed" | "noted, not ordered" | "skipped-inactive",
  ) => rows.filter((o) => o.result === result).length;
  const failed = rows
    .filter((o) => o.result === "failed")
    .slice(0, 8)
    .map((o) => `${o.resourceType} ${o.api} HTTP ${o.httpStatus ?? "none"}`)
    .join("; ");
  const noted = count("noted, not ordered");
  const inactive = count("skipped-inactive");
  const concepts = rows.filter((o) => o.note === "concept created").length;
  const hidden = rows.filter((o) => o.note === "created (non-coded; hidden in O3 chart)").length;
  return `${count("created")} written, ${count("skipped-duplicate")} already present${
    noted ? `, ${noted} noted but not ordered` : ""
  }${inactive ? `, ${inactive} inactive` : ""}${concepts ? `, ${concepts} concepts created` : ""}${
    hidden ? `, ${hidden} non-coded and hidden in the OpenMRS chart` : ""
  }, ${count("failed")} failed${failed ? ` (${failed})` : ""}.`;
}
const uuid = (v: string | undefined) => (z.uuid().safeParse(v).success ? v! : null);

export async function TransferSection({
  db,
  patients,
  query,
}: {
  db: Db;
  patients: { id: string; displayName: string | null }[];
  query: { transfer?: string; sent?: string; transferError?: string };
}) {
  let targets: { name: string; label: string }[] = [];
  let configError: string | null = null;
  try {
    targets = transferTargets();
  } catch (err) {
    if (!(err instanceof TransferTargetError)) throw err;
    configError = err.message;
  }
  const dryId = uuid(query.transfer);
  const sentId = uuid(query.sent);
  const [dry, sent] = await Promise.all([
    dryId ? db.transferJob.findUnique({ where: { id: dryId }, select: JOB }) : null,
    sentId ? db.transferJob.findUnique({ where: { id: sentId }, select: JOB }) : null,
  ]);
  const alreadySent = dry
    ? await db.transferJob.findUnique({ where: { approvedJobId: dry.id }, select: JOB })
    : null;
  const delivered = sent ?? alreadySent;
  const delivery = (delivered?.delivery ?? null) as Delivery | null;
  const byType = ((dry?.summary as { byType?: TypeRow[] } | null)?.byType ?? []) as TypeRow[];
  const targetLabel = (name: string | null) =>
    targets.find((t) => t.name === name)?.label ?? name ?? "the receiving EHR";

  const reviewed = Boolean(dry && dry.status === "SUCCEEDED" && dry.dryRun);
  const sentOk = Boolean(delivered?.deliveredAt && delivery);
  const canApprove = Boolean(reviewed && !delivered && targets.length);
  const drySeconds =
    dry?.startedAt && dry.finishedAt
      ? Math.max(0, (dry.finishedAt.getTime() - dry.startedAt.getTime()) / 1000)
      : null;
  const createdTotal = delivery?.created
    ? Object.values(delivery.created).reduce((a, b) => a + b, 0)
    : 0;
  const showCreated = Boolean(delivery?.created && Object.keys(delivery.created).length);

  return (
    <TransferProgressProvider>
      <section aria-labelledby="transfer-h" id="transfer">
        <h2 id="transfer-h">Transfer between EHRs</h2>
        <p className="section-lede">
          Each patient&rsquo;s record came from an outside EHR (Synthea, received as FHIR and
          C-CDA). A transfer maps it to a US Core 6.1.0 transaction bundle. A dry run shows what
          would be kept, changed or lost. A provider then approves it, and MediSync sends exactly
          the approved bundle to the receiving EHR.
        </p>
        {configError ? <p className="notice">{configError}</p> : null}
        {query.transferError ? (
          <p className="notice" role="alert">
            {query.transferError}
          </p>
        ) : null}

        <form action={startDryRun} className="flow-form">
          <PendingProbe kind="dry" />
          <div className="flow-card">
            <p className="eyebrow">Source EHR</p>
            <label htmlFor="transfer-patient">Patient</label>
            <select
              id="transfer-patient"
              name="patientId"
              defaultValue={dry?.patientId ?? patients[0]?.id}
            >
              {patients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName ? formatDisplayName(p.displayName) : p.id}
                </option>
              ))}
            </select>
            <p className="fine">
              {dry
                ? `Last dry run from ${dry.patient.sourceSystem}`
                : "Synthetic chart, FHIR and C-CDA"}
            </p>
          </div>
          <FlowArrow />
          <div className="flow-card flow-card-accent">
            <p className="eyebrow">Translation layer</p>
            <p className="flow-title">MediSync</p>
            <ul className="flow-list">
              <li>Map codes and fields</li>
              <li>Normalize units and terms</li>
              <li>Build a US Core 6.1.0 bundle</li>
            </ul>
          </div>
          <FlowArrow />
          <div className="flow-card">
            <p className="eyebrow">Destination EHR</p>
            <label htmlFor="transfer-target">Receiving EHR</label>
            <select id="transfer-target" name="target" defaultValue="">
              <option value="">US Core (no target profile)</option>
              {targets.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.label}
                </option>
              ))}
            </select>
            <p className="fine">{dry ? dry.targetProfile : "US Core 6.1.0 bundle"}</p>
          </div>
          <SubmitButton busyLabel="Running dry run…">1. Run dry run</SubmitButton>
        </form>

        <TransferPipeline
          patientName={
            formatDisplayName(dry?.patient.displayName ?? patients[0]?.displayName) || "the selected patient"
          }
          sourceSystem={dry?.patient.sourceSystem ?? null}
          targetProfile={dry?.targetProfile ?? null}
          dry={
            dry
              ? {
                  ok: reviewed,
                  status: dry.status,
                  selected: dry.resourcesSelected,
                  exported: dry.resourcesExported,
                  excluded: dry.resourcesExcluded,
                  completeness: dry.completeness,
                  seconds: drySeconds,
                }
              : null
          }
          delivery={
            delivered
              ? {
                  ok: sentOk,
                  target: targetLabel(delivered.target),
                  created: createdTotal,
                  httpStatus: delivery?.httpStatus ?? null,
                }
              : null
          }
          canApprove={canApprove}
        />

        {dry ? (
          <div className="dry-run">
            <h3>
              Dry run for {dry.patient.displayName ? formatDisplayName(dry.patient.displayName) : "patient"}: {dry.patient.sourceSystem} →{" "}
              {dry.targetProfile}
            </h3>
            {dry.status !== "SUCCEEDED" || !dry.dryRun ? (
              <p className="notice">
                This is not a successful dry run{dry.error ? ` (${dry.error})` : ""}.
              </p>
            ) : null}
            <ol className="stats">
              <li className="stat stat-metric">
                <span className="stat-value">{pct(dry.completeness)}</span>
                <span className="stat-label">Completeness</span>
                <span className="stat-note">source elements kept or changed</span>
              </li>
              <li className="stat stat-metric">
                <span className="stat-value">{dry.resourcesExported ?? "–"}</span>
                <span className="stat-label">Resources to send</span>
                <span className="stat-note">
                  of {dry.resourcesSelected ?? "–"} selected, each with a Provenance
                </span>
              </li>
              <li className={`stat ${dry.resourcesExcluded ? "stat-warn" : "stat-ok"}`}>
                <span className="stat-value">{dry.resourcesExcluded ?? "–"}</span>
                <span className="stat-label">Excluded</span>
                <span className="stat-note">fail a US Core mandatory element</span>
              </li>
            </ol>
            {reviewed && byType.length ? (
              <div className="meters">
                <div className="meters-head">
                  <h4 id="meters-h">Completeness by clinical category</h4>
                  <p className="fine">
                    Share of each category&rsquo;s source elements that arrive kept or changed. Bars
                    use the live dry-run summary.
                  </p>
                </div>
                <ul className="meter-grid" aria-labelledby="meters-h">
                  {byType.map((t) => {
                    const width = Math.max(0, Math.min(100, t.completeness * 100));
                    const tone =
                      t.completeness >= 0.995 ? "full" : t.completeness >= 0.9 ? "high" : "low";
                    return (
                      <li key={t.type} className="meter">
                        <div className="meter-top">
                          <span className="meter-name">{t.type}</span>
                          <span className={completenessBadge(t.completeness)}>
                            {pct(t.completeness)}
                          </span>
                        </div>
                        <progress
                          className={`meter-track meter-${tone}`}
                          aria-label={`${t.type} completeness`}
                          max={100}
                          value={Number(width.toFixed(1))}
                        />
                        <p className="meter-count">
                          <strong>{t.exported}</strong> of {t.selected} to send
                          {showCreated ? (
                            <span>
                              {" "}
                              · {delivery!.created[t.type] ?? 0} created in{" "}
                              {targetLabel(delivered!.target)}
                            </span>
                          ) : null}
                        </p>
                        <p className="meter-badges">
                          <span className="mbadge mbadge-kept">{t.kept} kept</span>
                          <span className={`mbadge${t.changed ? " mbadge-changed" : ""}`}>
                            {t.changed} changed
                          </span>
                          <span className={`mbadge${t.lost ? " mbadge-lost" : ""}`}>
                            {t.lost} lost
                          </span>
                          {t.excluded ? (
                            <span className="mbadge mbadge-lost">{t.excluded} excluded</span>
                          ) : null}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            <details className="report tech-table">
              <summary>
                <span className="name">Inspect technical element-level table</span>
                <span className="subtle">Counts by resource type, for engineers</span>
              </summary>
              <div className="table-scroll" tabIndex={0}>
                <table className="ledger">
                  <caption className="table-caption">Element-level diff by resource type</caption>
                  <thead>
                    <tr>
                      <th scope="col">Type</th>
                      <th scope="col" className="num">
                        To send
                      </th>
                      <th scope="col" className="num">
                        Kept
                      </th>
                      <th scope="col" className="num">
                        Changed
                      </th>
                      <th scope="col" className="num">
                        Lost
                      </th>
                      <th scope="col" className="num">
                        Completeness
                      </th>
                      {delivery?.created ? (
                        <th scope="col" className="num">
                          Created in {targetLabel(delivered!.target)}
                        </th>
                      ) : null}
                    </tr>
                  </thead>
                  <tbody>
                    {byType.map((t) => (
                      <tr key={t.type}>
                        <th scope="row">{t.type}</th>
                        <td className="num">
                          {t.exported}/{t.selected}
                        </td>
                        <td className="num">{t.kept}</td>
                        <td className={`num${t.changed ? " changed" : ""}`}>{t.changed}</td>
                        <td className={`num${t.lost ? " lost" : " zero"}`}>{t.lost}</td>
                        <td className="num">
                          <span className={completenessBadge(t.completeness)}>
                            {pct(t.completeness)}
                          </span>
                        </td>
                        {delivery?.created ? (
                          <td className="num">{delivery.created[t.type] ?? 0}</td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>

            <details className="report">
              <summary>
                <span className="name">Full fidelity report</span>
                <span className="subtle">Kept, changed, and lost elements</span>
              </summary>
              <pre className="raw">{dry.report}</pre>
            </details>

            {delivered ? (
              <div aria-live="polite">
                {delivered.deliveredAt && delivery ? (
                  <p className="sent" role="status">
                    <strong>Delivered to {targetLabel(delivered.target)}.</strong>{" "}
                    {Object.values(delivery.created).reduce((a, b) => a + b, 0)} resources created
                    (HTTP {delivery.httpStatus}); the patient is{" "}
                    <span className="mono">Patient/{delivery.targetPatientId}</span> there. Bundle{" "}
                    <span className="mono">{delivered.bundleSha256?.slice(0, 12)}</span> matches the
                    approved dry run.
                  </p>
                ) : (
                  <p className="notice" role="alert">
                    Not delivered to {targetLabel(delivered.target)}:{" "}
                    {delivery?.error ?? delivered.error}. Run a new dry run to try again.
                  </p>
                )}
                {delivery && outcomeSummary(delivery) ? (
                  <p className="fine">{outcomeSummary(delivery)}</p>
                ) : null}
              </div>
            ) : dry.status === "SUCCEEDED" && dry.dryRun && targets.length ? (
              <form action={approveAndSend} className="approve-bar">
                <PendingProbe kind="send" />
                <input type="hidden" name="jobId" value={dry.id} />
                <label className="approve-check">
                  <input type="checkbox" name="reviewed" value="yes" required />
                  <span>I read the fidelity report and approve this transfer</span>
                </label>
                <div className="approve-actions">
                  <label className="field-label" htmlFor="send-target">
                    Send to
                  </label>
                  <select id="send-target" name="target">
                    {targets.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                  <SubmitButton busyLabel="Sending…">2. Approve and send</SubmitButton>
                </div>
              </form>
            ) : !targets.length && !configError ? (
              <p className="fine">
                No receiving EHR is configured. Set TRANSFER_TARGETS and TRANSFER_&lt;NAME&gt;_URL
                (see .env.example). The mock EHR B is <span className="mono">pnpm mock:ehrb</span>.
                OpenEMR and OpenMRS setup is in docs/OPENEMR_TARGET.md and docs/OPENMRS_TARGET.md.
              </p>
            ) : null}
          </div>
        ) : null}
      </section>
    </TransferProgressProvider>
  );
}
