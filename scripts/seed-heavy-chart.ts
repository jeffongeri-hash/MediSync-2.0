// Idempotent seeder for ONE isolated synthetic heavy-chart stress-test patient (SYN-STRESS-1000,
// "Margaret900 StressTest", source system "stress-test"). ~1,090 FHIR R4 resources: 640 notes/documents,
// 330 labs (serial troponin + NT-proBNP LOINC 33762-6), 60 medications, 61 conditions/procedures/allergies.
// Re-running replaces this patient's rows in place (same ids), never duplicating them, and never touches
// other patients. Synthetic data only — zero real PHI.
// Usage: npx tsx scripts/seed-heavy-chart.ts [--clean]
import "dotenv/config";
import { createHash } from "node:crypto";
import { createDb } from "@/db";
import { rawTextAad, sealText } from "@/security/crypt";
import {
  STRESS_BIRTH_DATE,
  STRESS_MRN,
  STRESS_PATIENT_NAME,
  STRESS_SOURCE_SYSTEM,
  fixtureSha256,
  generateHeavyChart,
} from "@/lib/heavy-chart";

/** Deterministic UUID (v5-like, SHA-1 based) so re-seeding keeps stable ids. */
function stableUuid(name: string): string {
  const h = createHash("sha1").update("medisync-heavy-chart:" + name).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const PATIENT_ID = stableUuid("patient:" + STRESS_MRN);
const SOURCE_ID = stableUuid("source:" + STRESS_MRN);

async function main() {
  const db = createDb();
  try {
    const clean = process.argv.includes("--clean");
    const existing = await db.patient.findUnique({
      where: { sourceSystem_sourcePatientId: { sourceSystem: STRESS_SOURCE_SYSTEM, sourcePatientId: STRESS_MRN } },
      select: { id: true },
    });
    if (clean) {
      if (existing) {
        await db.$transaction([
          db.canonicalResource.deleteMany({ where: { patientId: existing.id } }),
          db.sourceRecord.deleteMany({ where: { patientId: existing.id } }),
          db.patient.delete({ where: { id: existing.id } }),
        ]);
      }
      console.log(`heavy-chart: removed stress-test patient ${STRESS_MRN}`);
      return;
    }

    const fixture = generateHeavyChart();
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      meta: { tag: [{ system: "urn:medisync:tag", code: "stress-test", display: "Synthetic heavy-chart stress test" }] },
      entry: fixture.resources.map((r) => ({ fullUrl: `${r.resourceType}/${r.fhirId}`, resource: r.resource })),
    };
    const rawText = JSON.stringify(bundle, null, 1);
    const sha256 = createHash("sha256").update(rawText).digest("hex");
    const patientId = existing?.id ?? PATIENT_ID;

    await db.$transaction(
      async (tx) => {
        await tx.patient.upsert({
          where: { id: patientId },
          create: {
            id: patientId,
            sourceSystem: STRESS_SOURCE_SYSTEM,
            sourcePatientId: STRESS_MRN,
            displayName: STRESS_PATIENT_NAME,
            birthDate: new Date(STRESS_BIRTH_DATE),
            gender: "female",
          },
          update: { displayName: STRESS_PATIENT_NAME, birthDate: new Date(STRESS_BIRTH_DATE), gender: "female" },
        });
        // Replace this patient's derived rows and raw source in place (scoped to the stress patient only).
        await tx.canonicalResource.deleteMany({ where: { patientId } });
        await tx.sourceRecord.deleteMany({ where: { patientId } });
        await tx.sourceRecord.create({
          data: {
            id: SOURCE_ID,
            patientId,
            format: "FHIR_BUNDLE",
            sourceSystem: STRESS_SOURCE_SYSTEM,
            sourceRecordId: STRESS_MRN,
            filename: "syn-stress-1000-heavy-chart.json",
            contentType: "application/fhir+json",
            rawText: sealText(rawText, rawTextAad(sha256)),
            sha256,
            byteSize: Buffer.byteLength(rawText),
            summary: { stressTest: true, mrn: STRESS_MRN, fixtureSha256: fixtureSha256(fixture), resourceCounts: fixture.breakdown },
            parsedAt: new Date(),
          },
        });
        const rows = fixture.resources.map((r) => ({
          id: stableUuid(`canonical:${r.resourceType}/${r.fhirId}`),
          patientId,
          sourceRecordId: SOURCE_ID,
          resourceType: r.resourceType,
          fhirId: r.fhirId,
          resource: r.resource as object,
          sourcePath: r.sourcePath,
          sourceSystem: STRESS_SOURCE_SYSTEM,
          sourceDate: r.sourceDate ? new Date(r.sourceDate) : null,
        }));
        for (let i = 0; i < rows.length; i += 250) await tx.canonicalResource.createMany({ data: rows.slice(i, i + 250) });
      },
      { timeout: 120_000 },
    );

    const counts = await db.canonicalResource.groupBy({ by: ["resourceType"], where: { patientId }, _count: { _all: true } });
    const total = counts.reduce((n, c) => n + c._count._all, 0);
    console.log(`heavy-chart: ${existing ? "replaced" : "created"} ${STRESS_MRN} (${STRESS_PATIENT_NAME}) patient_id=${patientId}`);
    console.log(`heavy-chart: ${total} canonical resources — ` + counts.map((c) => `${c.resourceType} ${c._count._all}`).sort().join(", "));
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error("heavy-chart seed failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
