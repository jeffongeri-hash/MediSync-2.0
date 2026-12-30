import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { recordAudit } from "@/audit";
import { getDb } from "@/db";
import type { ReconRow } from "@/reconcile/rows";
import { RECONCILE_SOURCE } from "@/reconcile/run";
import { allows, Role } from "@/security/roles";
import { patientAccess } from "@/smart/next";
import { clinicianLabel, type RuleFlag } from "@/reconcile/build";
import { day } from "@/reconcile/rows";
import { Submit } from "../../../../app-motion";
import { AppShell, humanize, Notice, PageHead, severityTone } from "../../../../app-shell";
import { StatusPill } from "../../../../site-icons";
import { decide } from "../../../actions";
import { JsonEditor, NoteField } from "./editor";

function Context({ title, row, side }: { title: string; row: ReconRow | null; side: string }) {
  const facts = row
    ? (
        [
          ["Status", row.status],
          [row.family === "medication" ? "Start" : "Onset", day(row.start)],
          ["End", day(row.end)],
          ["Dose", row.dose],
          ["Directions", row.dosageText],
          ["Criticality", row.criticality],
          [
            "Reactions",
            row.reactions
              .map((r) => (r.severity ? `${r.manifestation} (${r.severity})` : r.manifestation))
              .join("; "),
          ],
          ["Code", row.code],
        ] as [string, string | null][]
      ).filter(([, v]) => Boolean(v))
    : [];
  return (
    <div className="au-context au-rise" data-side={side}>
      <p className="au-label">{title}</p>
      {row ? (
        <>
          <p className="au-row-title">{row.display}</p>
          <dl className="au-facts">
            {facts.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <p className="au-sub">Not in this record</p>
      )}
    </div>
  );
}

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "MediSync Reconcile · Edit" };

// Edit = a provider-authored copy of the incoming row (or the current one when there is none), validated against the
// canonical schema on save. The copy is stored on the decision; canonical rows are never written.
export default async function EditItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ patientId: string; itemId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { patientId, itemId } = await params;
  const { error } = await searchParams;
  if (!z.uuid().safeParse(patientId).success || !z.uuid().safeParse(itemId).success) notFound();
  const db = getDb();
  const patient = await db.patient.findUnique({
    where: { id: patientId },
    select: { id: true, sourceSystem: true },
  });
  if (!patient) notFound();
  const access = await patientAccess(patient);
  if (!access) notFound();
  const item = await db.reconciliationItem.findFirst({
    where: { id: itemId, run: { patientId } },
    include: { run: { select: { id: true } } },
  });
  if (!item) notFound();
  const sourceId = item.incomingId ?? item.currentId!;
  const source = await db.canonicalResource.findUniqueOrThrow({ where: { id: sourceId } });
  const latestEdit = await db.reconciliationDecision.findFirst({
    where: { itemId, action: "EDIT" },
    orderBy: { id: "desc" },
  });
  await recordAudit(db, {
    actor: access.actor,
    action: "READ",
    // The row read may be the outside record's (another patient index row in a SMART launch run).
    patientId: source.patientId,
    entityType: source.resourceType,
    entityId: source.id,
    source: RECONCILE_SOURCE,
  });
  const shown = (item.incoming ?? item.current) as unknown as ReconRow;
  const draft = JSON.stringify(
    latestEdit?.editedResource ?? source.mapped ?? source.resource,
    null,
    2,
  );

  const current = item.current as unknown as ReconRow | null;
  const incoming = item.incoming as unknown as ReconRow | null;
  const flags = (item.flags ?? []) as unknown as RuleFlag[];
  const back = `/reconcile/${patientId}#item-${item.ordinal}`;

  return (
    <AppShell route={access.session ? "smart" : "reconcile"}>
      <PageHead
        back={{ href: back, label: "Back to reconciliation" }}
        title={`Edit: ${shown.display}`}
        lede={
          <>
            Change the {shown.resourceType} below and save. The copy must pass the same FHIR R4
            checks as ingested records. It is saved as your decision on this line, not written to
            the chart.
          </>
        }
        meta={
          <>
            <StatusPill tone="neutral">
              {clinicianLabel({ match: item.match, current, incoming })}
            </StatusPill>
            <span className="au-code">{shown.resourceType}</span>
          </>
        }
      />
      {error ? <Notice>{error}</Notice> : null}
      <div className="au-edit-grid">
        <div className="au-edit-context">
          <Context title="Current chart" row={current} side="current" />
          <Context title="Incoming (outside record)" row={incoming} side="incoming" />
          {flags.length > 0 ? (
            <ul className="au-flags">
              {flags.map((f, i) => (
                <li key={i} className="au-flag" data-tone={severityTone(f.severity)}>
                  <span
                    className="au-dot"
                    data-tone={severityTone(f.severity)}
                    aria-hidden="true"
                  />
                  <span>
                    <strong>{humanize(f.code)}</strong> {f.message}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        {allows(access.role, Role.PROVIDER) ? (
          <form action={decide} className="au-edit-form">
            <input type="hidden" name="patientId" value={patientId} />
            <input type="hidden" name="runId" value={item.run.id} />
            <input type="hidden" name="itemId" value={itemId} />
            <input type="hidden" name="anchor" value={`item-${item.ordinal}`} />
            <input type="hidden" name="action" value="EDIT" />
            <JsonEditor key={draft} draft={draft} resourceType={shown.resourceType} />
            <NoteField />
            <div className="au-actions">
              <Submit>Save edited copy</Submit>
              <Link className="au-btn" data-variant="ghost" href={back}>
                Cancel
              </Link>
            </div>
          </form>
        ) : (
          <Notice tone="info">
            You can read this line. Saving an edited copy needs the provider role.
          </Notice>
        )}
      </div>
    </AppShell>
  );
}
