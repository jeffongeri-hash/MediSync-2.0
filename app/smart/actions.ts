"use server";
// Starts a reconciliation inside a SMART launch: the current chart is what the launching EHR returned, and the
// incoming chart is another stored patient (Synthea C-CDA, another EHR launch, or an /intake upload).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { runReconciliation } from "@/reconcile/run";
import { userOf } from "@/security/access";
import { allows, Role } from "@/security/roles";
import { RULES } from "@/security/ratelimit";
import { isOutsideChart, OUTSIDE_FORMATS } from "@/smart/outside";
import { currentSession, limitAction } from "@/smart/next";

export async function startSmartRun(formData: FormData) {
  const picked = z.uuid().safeParse(formData.get("incomingPatientId"));
  const session = await currentSession();
  if (!session?.authorizedAt || !session.patientId || !session.sourceRecordId)
    redirect("/smart?error=no_session");
  if ((await limitAction(RULES.decide, session)) !== null) redirect("/smart?error=rate_limited");
  const db = getDb();
  const user = await userOf(db, session);
  if (!user || !allows(user.role, Role.PROVIDER)) redirect("/smart?error=forbidden");
  if (!picked.success || picked.data === session.patientId) redirect("/smart?error=outside_record");
  const outside = await db.patient.findFirst({
    where: {
      id: picked.data,
      sourceRecords: { some: { format: { in: [...OUTSIDE_FORMATS] } } },
    },
    select: { id: true, sourceSystem: true, sourceRecords: { select: { format: true } } },
  });
  if (
    !outside ||
    !isOutsideChart(
      { id: outside.id, sourceSystem: outside.sourceSystem, formats: outside.sourceRecords.map((r) => r.format) },
      session.patientId,
    )
  )
    redirect("/smart?error=outside_record");
  await runReconciliation(db, {
    patientId: session.patientId,
    actor: user.actor,
    scope: { currentSourceRecordId: session.sourceRecordId, incomingPatientId: outside.id },
  });
  revalidatePath("/smart");
  redirect(`/reconcile/${session.patientId}`);
}
