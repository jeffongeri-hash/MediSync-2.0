"use server";
// Reconcile form actions. Plain <form> posts, so they work without client JS. Both need the provider role: on a
// patient opened by a SMART launch, as the launch's user and only from that launch; on a seeded patient, as the demo
// provider in demo mode. Nothing here writes canonical rows.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { recordAudit } from "@/audit";
import { getDb } from "@/db";
import { DecisionError, recordDecision, runReconciliation } from "@/reconcile/run";
import { allows, Role, RoleError } from "@/security/roles";
import { RULES } from "@/security/ratelimit";
import type { CapabilitySummary } from "@/smart/capability";
import { postAcceptedWrites, writesFor, writtenItemIds, type WriteOutcome, type WriteReport } from "@/smart/commit";
import { smartConfig } from "@/smart/config";
import { unseal } from "@/smart/crypto";
import { limitAction, patientAccess } from "@/smart/next";
import { loadWriteItems } from "@/smart/writeback";

async function access(patientId: string) {
  const patient = await getDb().patient.findUniqueOrThrow({
    where: { id: patientId },
    select: { id: true, sourceSystem: true },
  });
  const a = await patientAccess(patient);
  if (!a) redirect("/smart?error=no_session");
  const wait = await limitAction(RULES.decide, a.session);
  if (wait !== null)
    redirect(`/reconcile/${patientId}?error=${encodeURIComponent(`Too many requests. Try again in ${wait} seconds.`)}`);
  if (!allows(a.role, Role.PROVIDER))
    redirect(
      `/reconcile/${patientId}?error=${encodeURIComponent(new RoleError(Role.PROVIDER, a.role).message)}`,
    );
  return a;
}

const runForm = z.object({ patientId: z.uuid() });
const decideForm = z.object({
  patientId: z.uuid(),
  runId: z.uuid(),
  itemId: z.uuid().optional(),
  claimId: z.uuid().optional(),
  anchor: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  action: z.enum(["ACCEPT", "REJECT", "EDIT"]),
  note: z.string().max(500).optional(),
  edited: z.string().max(200_000).optional(),
});

const field = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" && v.length > 0 ? v : undefined;
};

export async function startRun(formData: FormData) {
  const { patientId } = runForm.parse({ patientId: field(formData, "patientId") });
  const db = getDb();
  const { actor, session } = await access(patientId);
  if (session) {
    // A launched patient re-runs against the same outside record it was last reconciled with.
    const last = await db.reconciliationRun.findFirst({
      where: { patientId, incomingPatientId: { not: null } },
      orderBy: { createdAt: "desc" },
      select: { incomingPatientId: true },
    });
    if (!last?.incomingPatientId || !session.sourceRecordId) redirect("/smart");
    await runReconciliation(db, {
      patientId,
      actor,
      scope: {
        currentSourceRecordId: session.sourceRecordId,
        incomingPatientId: last.incomingPatientId,
      },
    });
  } else await runReconciliation(db, { patientId, actor });
  revalidatePath("/reconcile", "layout");
  redirect(`/reconcile/${patientId}`);
}

export async function decide(formData: FormData) {
  const f = decideForm.parse(
    Object.fromEntries(
      ["patientId", "runId", "itemId", "claimId", "anchor", "action", "note", "edited"].map((k) => [
        k,
        field(formData, k),
      ]),
    ),
  );
  const { actor } = await access(f.patientId);
  const target = f.itemId ? { itemId: f.itemId } : f.claimId ? { claimId: f.claimId } : null;
  let error: string | null = null;
  const ownRun = await getDb().reconciliationRun.count({
    where: { id: f.runId, patientId: f.patientId },
  });
  if (!ownRun) error = "That run does not belong to this patient.";
  else if (!target) error = "Nothing to decide on.";
  else {
    let editedResource: unknown;
    if (f.action === "EDIT") {
      try {
        editedResource = JSON.parse(f.edited ?? "");
      } catch {
        error = "The edited copy is not valid JSON.";
      }
    }
    if (!error) {
      try {
        await recordDecision(getDb(), {
          runId: f.runId,
          target,
          action: f.action,
          actor,
          note: f.note,
          editedResource,
        });
      } catch (e) {
        if (!(e instanceof DecisionError)) throw e;
        error = e.message;
      }
    }
  }
  if (error && f.action === "EDIT" && f.itemId)
    redirect(`/reconcile/${f.patientId}/items/${f.itemId}?error=${encodeURIComponent(error)}`);
  revalidatePath("/reconcile", "layout");
  const query = error ? `?error=${encodeURIComponent(error)}` : "";
  redirect(`/reconcile/${f.patientId}${query}${f.anchor ? `#${f.anchor}` : ""}`);
}

const BULK_CATEGORY = z.enum(["PROBLEM", "MEDICATION", "ALLERGY", "PMH", "IMMUNIZATION", "NOTE"]);

export async function decideBulk(formData: FormData) {
  const patientId = field(formData, "patientId");
  const runId = field(formData, "runId");
  const action = field(formData, "action");
  const category = BULK_CATEGORY.safeParse(field(formData, "category"));
  if (!patientId || !runId || (action !== "ACCEPT" && action !== "REJECT") || !category.success)
    redirect("/reconcile");
  const { actor } = await access(patientId);
  const own = await getDb().reconciliationRun.count({ where: { id: runId, patientId } });
  if (!own) redirect(`/reconcile/${patientId}?error=${encodeURIComponent("That run does not belong to this patient.")}`);
  const items = await getDb().reconciliationItem.findMany({
    where: { runId, category: category.data, match: "NEW" },
    select: { id: true },
  });
  for (const item of items)
    await recordDecision(getDb(), { runId, target: { itemId: item.id }, action, actor, note: "bulk" });
  revalidatePath("/reconcile", "layout");
  redirect(`/reconcile/${patientId}`);
}

function commitMessage(result: WriteReport, hasToken: boolean): string {
  if (!hasToken) return `No write token for this launch. ${result.queued} line(s) stayed in the export package.`;
  if (result.sent === 0 && result.queued === 0) return "Nothing accepted to send.";
  const lines = result.results.map((r) =>
    r.error === "already written"
      ? `${r.method} ${r.resourceType} already written`
      : r.ok
        ? `${r.method} ${r.resourceType} HTTP ${r.status}${r.createdId ? ` id ${r.createdId}` : ""}`
        : `${r.method} ${r.resourceType} not written${r.status ? ` HTTP ${r.status}` : ""}${r.error ? `: ${r.error}` : ""}`,
  );
  return `${result.sent} written, ${result.queued} not written. ${lines.join(" | ")}`;
}

export async function commitAccepted(formData: FormData) {
  const patientId = field(formData, "patientId");
  const runId = field(formData, "runId");
  if (!patientId || !runId) redirect("/reconcile");
  const { actor, session } = await access(patientId);
  if (!session?.iss || !session.fhirPatientId)
    redirect(`/reconcile/${patientId}?error=${encodeURIComponent("Commit needs an EHR launch.")}`);
  const own = await getDb().reconciliationRun.count({ where: { id: runId, patientId } });
  if (!own) redirect(`/reconcile/${patientId}?error=${encodeURIComponent("That run does not belong to this patient.")}`);
  let token: string | null = null;
  let cred: { access: string; refresh?: string; tokenUrl?: string; clientId?: string } | null = null;
  if (session.writeTokenEnc) {
    try {
      const raw = unseal<unknown>(session.writeTokenEnc, smartConfig().sessionKey, session.id);
      cred =
        typeof raw === "string"
          ? { access: raw }
          : raw && typeof raw === "object" && typeof (raw as { access?: unknown }).access === "string"
            ? (raw as { access: string; refresh?: string; tokenUrl?: string; clientId?: string })
            : null;
      token = cred?.access ?? null;
    } catch {
      token = null;
    }
  }
  const capability =
    ((session.fetchSummary ?? {}) as { capability?: CapabilitySummary | null }).capability ?? null;
  const db = getDb();
  const prior = await db.auditLog.findMany({
    where: { entityType: "ReconciliationRun", entityId: runId, action: "EXPORT", source: "reconcile:commit" },
    select: { details: true },
  });
  const already = writtenItemIds(prior.map((row) => row.details));
  const encounter =
    session.encounterId ??
    (
      await db.canonicalResource.findFirst({
        where: { patientId, resourceType: "Encounter", duplicateOfId: null },
        orderBy: { sourceDate: "desc" },
        select: { fhirId: true },
      })
    )?.fhirId ??
    null;
  const entries = writesFor({
    runId,
    items: await loadWriteItems(db, runId),
    capability,
    fhirPatientId: session.fhirPatientId,
    now: new Date(),
    encounter,
    practitioner: session.fhirUser,
  });
  const pending = entries.filter((entry) => !entry.itemId || !already.has(entry.itemId));
  const skipped: WriteOutcome[] = entries
    .filter((entry) => entry.itemId && already.has(entry.itemId))
    .map((entry) => ({
      method: entry.request.method,
      resourceType: typeof entry.resource.resourceType === "string" ? entry.resource.resourceType : "Resource",
      url: entry.request.url,
      status: null,
      location: null,
      createdId: null,
      ok: true,
      itemId: entry.itemId,
      error: "already written",
    }));
  const result = await postAcceptedWrites({
    iss: session.iss,
    token,
    entries: pending,
    refresh: async () => {
      if (!cred?.refresh || !cred.tokenUrl) return null;
      const body = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: cred.refresh,
        ...(cred.clientId ? { client_id: cred.clientId } : {}),
      });
      const res = await fetch(cred.tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body,
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return null;
      const json = (await res.json().catch(() => null)) as { access_token?: unknown } | null;
      return json && typeof json.access_token === "string" ? json.access_token : null;
    },
  });
  result.results = [...skipped, ...result.results];
  result.sent += skipped.length;
  const written = writtenItemIds([
    ...prior.map((row) => row.details),
    {
      written: result.results
        .filter((row) => row.ok && row.itemId && row.error !== "already written")
        .map((row) => row.itemId)
        .join(","),
    },
  ]);
  await recordAudit(getDb(), {
    actor,
    action: "EXPORT",
    patientId,
    entityType: "ReconciliationRun",
    entityId: runId,
    source: "reconcile:commit",
    details: {
      sent: result.sent,
      queued: result.queued,
      hasToken: token !== null,
      written: [...written].join(","),
      results: result.results
        .map((r) =>
          [
            r.method,
            r.resourceType,
            r.ok ? `HTTP ${r.status ?? ""}` : `not written${r.status ? ` HTTP ${r.status}` : ""}`,
            r.createdId ? `id ${r.createdId}` : "",
            r.error ?? "",
          ]
            .filter(Boolean)
            .join(" "),
        )
        .join(" | ")
        .slice(0, 2000),
    },
  });
  const message = commitMessage(result, token !== null);
  const succeeded = token !== null && result.sent > 0 && result.queued === 0;
  revalidatePath("/reconcile", "layout");
  redirect(`/reconcile/${patientId}?${succeeded ? "sent" : "error"}=${encodeURIComponent(message)}`);
}
