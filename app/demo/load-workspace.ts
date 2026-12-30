import { cookies } from "next/headers";
import { recordAudit } from "@/audit";
import { getDb } from "@/db";
import { resolveClinicalAiProvider } from "@/lib/clinical-ai";
import { loadDemoClinicalContexts } from "@/lib/clinical-chart";
import { loadLiveSpecialtySuite } from "@/lib/clinical-snapshot-live";
import { loadSafetyPanelSeeds } from "@/lib/safety-panel/load";
import { DEMO_COOKIE, demoIdentity } from "@/security/access";

/** Record a READ for each demo chart the workspace or snapshot API just loaded. */
export async function auditDemoChartReads(patientIds: string[]) {
  if (patientIds.length === 0) return;
  const who = demoIdentity((await cookies()).get(DEMO_COOKIE)?.value);
  await recordAudit(
    getDb(),
    patientIds.map((id) => ({
      actor: who.actor,
      action: "READ" as const,
      patientId: id,
      entityType: "Patient",
      entityId: id,
      source: "demo",
    })),
  );
}

/** Shared server data for the /demo and /sidebar workspaces. Synthetic data only. */
export async function loadWorkspaceProps() {
  const db = getDb();
  const [liveSuite, patients, safetyPanels] = await Promise.all([
    loadLiveSpecialtySuite(),
    loadDemoClinicalContexts(db),
    loadSafetyPanelSeeds(db),
  ]);
  await auditDemoChartReads(patients.map((p) => p.patientId));
  return {
    liveSuite,
    patients,
    safetyPanels,
    initialProviderLabel: resolveClinicalAiProvider().label,
  };
}
