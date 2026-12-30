// Server-only registration for the safety-query hard router: gives it the Postgres safety-panel seeds
// (same records the pinned panel uses) and live specialty snapshots. Imported only by API routes, never by
// client components, so the database driver stays out of the browser bundle. Synthetic data only.
import { getDb } from "@/db";
import { loadSafetyPanelSeeds } from "./load";
import { loadLiveSpecialtySuite } from "@/lib/clinical-snapshot-live";
import {
  registerLiveSpecialtyLookup,
  registerSafetyPanelLoader,
  type LiveSpecialtyLookup,
} from "./hard-route";

let registered = false;

export function registerServerSafetyPanelSources(): void {
  if (registered) return;
  registered = true;
  registerSafetyPanelLoader(async (patientId) => {
    try {
      const seeds = await loadSafetyPanelSeeds(getDb());
      const seed = seeds[patientId];
      return seed ? { who: seed.who, docs: seed.docs, chiefComplaint: seed.chiefComplaint } : null;
    } catch {
      return null;
    }
  });
  registerLiveSpecialtyLookup(async (specialty, patient) => {
    const suite = await loadLiveSpecialtySuite(patient ? { patients: { [specialty]: patient } } : {});
    const loaded = (suite as unknown as Record<string, { snapshot?: unknown } | undefined>)[specialty];
    return (loaded?.snapshot as Awaited<ReturnType<LiveSpecialtyLookup>>) ?? null;
  });
}
