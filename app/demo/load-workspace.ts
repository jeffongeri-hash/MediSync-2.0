import { getDb } from "@/db";
import { resolveClinicalAiProvider } from "@/lib/clinical-ai";
import { loadDemoClinicalContexts } from "@/lib/clinical-chart";
import { loadLiveSpecialtySuite } from "@/lib/clinical-snapshot-live";
import { loadSafetyPanelSeeds } from "@/lib/safety-panel/load";

/** Shared server data for the /demo and /sidebar workspaces. Synthetic data only. */
export async function loadWorkspaceProps() {
  const db = getDb();
  const [liveSuite, patients, safetyPanels] = await Promise.all([
    loadLiveSpecialtySuite(),
    loadDemoClinicalContexts(db),
    loadSafetyPanelSeeds(db),
  ]);
  return {
    liveSuite,
    patients,
    safetyPanels,
    initialProviderLabel: resolveClinicalAiProvider().label,
  };
}
