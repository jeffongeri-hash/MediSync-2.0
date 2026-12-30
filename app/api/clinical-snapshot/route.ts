// GET /api/clinical-snapshot — specialty Cross-EHR snapshots from live FHIR R4 sources.
// Sources: MediSync Postgres canonical FHIR store, plus OpenEMR / OpenMRS FHIR R4 endpoints when
// configured and reachable. Each specialty reports its data source ("Live FHIR R4 / Postgres",
// "Live FHIR R4 / OpenEMR", "Live FHIR R4 / OpenMRS", or "Synthetic fallback").
// Query: ?specialty=chest-pain|elderly-fall|obgyn|pediatrics  &patient=<postgres patient id or name>
//        &question=<optional Q&A, answered in the provider-first layout>
// Synthetic data only.
import type { NextRequest } from "next/server";
import { auditDemoChartReads } from "../../demo/load-workspace";
import { getDb } from "@/db";
import { guarded } from "@/http";
import { answerSpecialtySnapshotQuestion, type SpecialtySnapshotId } from "@/lib/clinical-snapshot";
import { loadLiveSpecialtySuite, SPECIALTY_IDS } from "@/lib/clinical-snapshot-live";
import { demoMode } from "@/security/roles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = guarded("GET /api/clinical-snapshot", async (request: NextRequest) => {
  if (!demoMode()) {
    return Response.json({ error: "Demo mode is required for clinical snapshots." }, { status: 403 });
  }
  const url = new URL(request.url);
  const specialty = url.searchParams.get("specialty");
  if (specialty && !SPECIALTY_IDS.includes(specialty as SpecialtySnapshotId)) {
    return Response.json({ error: "Unknown specialty.", allowed: SPECIALTY_IDS }, { status: 400 });
  }
  const patient = url.searchParams.get("patient") ?? undefined;
  const question = url.searchParams.get("question") ?? undefined;
  const ids = specialty ? [specialty as SpecialtySnapshotId] : SPECIALTY_IDS;
  const patients = patient ? Object.fromEntries(ids.map((id) => [id, patient])) : undefined;

  const suite = await loadLiveSpecialtySuite({ patients });
  const charts = await getDb().patient.findMany({
    where: { sourceSystem: { not: "stress-test" } },
    select: { id: true },
  });
  await auditDemoChartReads(charts.map((p) => p.id));
  const snapshots = Object.fromEntries(
    ids.map((id) => {
      const loaded = suite[id];
      const answer = question ? answerSpecialtySnapshotQuestion(id, question, loaded.snapshot) : undefined;
      return [
        id,
        {
          dataSource: loaded.dataSource,
          live: loaded.live,
          patient: loaded.patient,
          resourceCounts: loaded.resourceCounts,
          ...(loaded.fallbackReason ? { fallbackReason: loaded.fallbackReason } : {}),
          snapshot: loaded.snapshot,
          ...(answer ? { answer: { ...answer, dataSource: loaded.dataSource } } : {}),
        },
      ];
    }),
  );
  return Response.json(
    { sources: suite.sources, loadedAt: suite.loadedAt, snapshots },
    { status: 200, headers: { "cache-control": "no-store" } },
  );
});
