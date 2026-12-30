// Live FHIR R4 snapshot backend + provider-first specialty Q&A. Synthetic fixtures only.
import { describe, expect, it } from "vitest";
import {
  answerSpecialtySnapshotQuestion,
  buildSyntheticChestPainSnapshot,
  type SpecialtySnapshotId,
} from "./clinical-snapshot";
import {
  assembleLiveSpecialtySuite,
  buildLiveChestPainSnapshot,
  buildLiveElderlyFallSnapshot,
  buildLiveObgynSnapshot,
  buildLivePediatricsSnapshot,
  externalFhirConfigs,
  loadLiveSpecialtySuite,
  LIVE_POSTGRES_LABEL,
  SYNTHETIC_FALLBACK_LABEL,
  type LivePatientChart,
  type LiveResource,
  type LiveSourceStatus,
} from "./clinical-snapshot-live";
import { renderResponseText } from "./clinical-stream";

const AS_OF = "2026-12-24T12:00:00Z";
const LOINC = "http://loinc.org";

function res(resourceType: string, fhirId: string, resource: Record<string, unknown>, sourcePath = "Bundle.entry[1].resource"): LiveResource {
  return { resourceType, fhirId, resource: { resourceType, id: fhirId, ...resource }, sourcePath, sourceSystem: "synthea", origin: "postgres" };
}
const obs = (id: string, loinc: string, display: string, value: number, unit: string, when: string) =>
  res("Observation", id, {
    status: "final",
    code: { coding: [{ system: LOINC, code: loinc, display }], text: display },
    effectiveDateTime: when,
    valueQuantity: { value, unit },
  });
const med = (id: string, name: string, status = "active", when = "2026-06-01") =>
  res("MedicationRequest", id, { status, intent: "order", medicationCodeableConcept: { text: name }, authoredOn: when, dosageInstruction: [{ text: "Take daily" }] });

function chart(name: string, birthDate: string, gender: string, resources: LiveResource[]): LivePatientChart {
  return {
    patientKey: "pg-" + name.split(" ")[0],
    sourceSystem: "synthea",
    displayName: name,
    birthDate,
    gender,
    origin: "postgres",
    resources: [res("Patient", "pat-" + name.split(" ")[0], { birthDate, gender }, "Bundle.entry[0].resource"), ...resources],
  };
}

const chest = chart("Testa Cardiac", "1960-01-01", "female", [
  obs("ntp-1", "33762-6", "Natriuretic peptide.B prohormone N-Terminal [Mass/volume] in Serum or Plasma", 1646.7, "pg/mL", "2026-02-15T11:41:12Z"),
  obs("tni-1", "89579-7", "Troponin I.cardiac [Mass/volume] in Serum or Plasma by High sensitivity method", 52, "ng/L", "2026-02-15T11:41:12Z"),
  obs("bmp-cr", "2160-0", "Creatinine [Mass/volume] in Serum or Plasma", 1.1, "mg/dL", "2026-02-16T11:41:12Z"),
  obs("bmp-na", "2951-2", "Sodium [Moles/volume] in Serum or Plasma", 139, "mmol/L", "2026-02-16T11:41:12Z"),
  res("Procedure", "echo-1", { status: "completed", code: { text: "Echocardiography (procedure)" }, performedPeriod: { start: "2026-09-02T12:58:29Z" } }),
  med("med-asa", "Aspirin 81 MG Oral Tablet"),
  med("med-old", "Warfarin 5 MG Oral Tablet", "completed"),
]);

const elderly = chart("Testb Elder", "1942-03-03", "female", [
  med("med-warf", "Warfarin Sodium 4 MG Oral Tablet"),
  med("med-diph", "diphenhydrAMINE Hydrochloride 25 MG Oral Tablet"),
  med("med-lis", "lisinopril 20 MG Oral Tablet"),
  obs("inr-1", "6301-6", "INR in Platelet poor plasma by Coagulation assay", 2.7, "{INR}", "2026-12-01T10:00:00Z"),
  res("Procedure", "tha-1", { status: "completed", code: { text: "Total hip replacement, right" }, performedDateTime: "2021-05-01" }),
]);

const ob = chart("Testc Obgyn", "1995-06-06", "female", [
  obs("hgb-2", "718-7", "Hemoglobin [Mass/volume] in Blood", 10.4, "g/dL", "2026-10-01T10:00:00Z"),
  obs("hgb-1", "718-7", "Hemoglobin [Mass/volume] in Blood", 11.6, "g/dL", "2026-06-01T10:00:00Z"),
  obs("hct-2", "4544-3", "Hematocrit", 31.8, "%", "2026-10-01T10:00:00Z"),
  res("Observation", "abo-1", { status: "final", code: { coding: [{ system: LOINC, code: "883-9", display: "ABO group" }] }, effectiveDateTime: "2026-01-01", valueCodeableConcept: { text: "O" } }),
  res("Observation", "rh-1", { status: "final", code: { coding: [{ system: LOINC, code: "10331-7", display: "Rh [Type] in Blood" }] }, effectiveDateTime: "2026-01-01", valueCodeableConcept: { text: "Negative" } }),
  obs("a1c-1", "4548-4", "Hemoglobin A1c/Hemoglobin.total in Blood", 5.4, "%", "2026-10-01T10:00:00Z"),
]);

const peds = chart("Testd Child", "2020-04-04", "male", [
  res("Immunization", "imm-1", { status: "completed", vaccineCode: { text: "DTaP" }, occurrenceDateTime: "2021-04-04" }),
  res("Immunization", "imm-2", { status: "completed", vaccineCode: { text: "MMR" }, occurrenceDateTime: "2021-04-04" }),
  res("Immunization", "imm-3", { status: "completed", vaccineCode: { text: "Influenza, split virus" }, occurrenceDateTime: "2025-10-04" }),
  obs("wt-1", "29463-7", "Body Weight", 21.5, "kg", "2026-10-04T10:00:00Z"),
  res("AllergyIntolerance", "alg-1", { code: { text: "Penicillin V (substance)" }, reaction: [{ manifestation: [{ text: "Hives" }] }] }),
  med("med-alb", "albuterol 0.83 MG/ML Inhalation Solution"),
  res("Procedure", "xr-1", { status: "completed", code: { text: "Plain X-ray of forearm" }, performedDateTime: "2026-04-18" }),
]);

const pgUp: LiveSourceStatus[] = [{ source: "postgres", configured: true, reachable: true, detail: LIVE_POSTGRES_LABEL, patients: 4 }];
const all = [chest, elderly, ob, peds];

describe("live FHIR snapshot assembly — all four specialties", () => {
  const suite = assembleLiveSpecialtySuite(all, pgUp, { asOf: AS_OF });

  it("marks each matched specialty as Live FHIR R4 / Postgres with the matched patient", () => {
    expect(suite["chest-pain"].dataSource).toBe(LIVE_POSTGRES_LABEL);
    expect(suite["chest-pain"].patient?.name).toBe("Testa Cardiac");
    expect(suite["elderly-fall"].patient?.name).toBe("Testb Elder");
    expect(suite.obgyn.patient?.name).toBe("Testc Obgyn");
    expect(suite.pediatrics.patient?.name).toBe("Testd Child");
    for (const id of ["chest-pain", "elderly-fall", "obgyn", "pediatrics"] as const) expect(suite[id].live).toBe(true);
  });

  it("chest pain uses NT-proBNP LOINC 33762-6 and never BMP", () => {
    const s = suite["chest-pain"].snapshot;
    expect(s.ntProbnp.loinc).toBe("33762-6");
    expect(s.ntProbnp.latest?.value).toBe(1646.7);
    expect(s.ntProbnp.assayLabel).toBe("NT-proBNP");
    expect(s.troponin.latest?.value).toBe(52);
    const json = JSON.stringify(s);
    expect(json).not.toMatch(/\bBMP\b|Basic metabolic/i);
    expect(s.ntProbnp.latest?.evidence.provenance).toMatchObject({ kind: "fhir", resourceType: "Observation", fhirId: "ntp-1", sourcePath: "Bundle.entry[1].resource" });
    expect(s.echocardiogram.date).toBe("2026-09-02");
    expect(s.bloodThinners.map((b) => b.name)).toEqual(["Aspirin"]);
    expect(s.sources[0]?.sourceEhr).toBe("MediSync Postgres");
  });

  it("elderly fall pulls live blood thinners, INR, Beers meds and joint replacements with provenance", () => {
    const s = suite["elderly-fall"].snapshot;
    expect(s.patient.age).toBe(84);
    expect(s.bloodThinners.map((b) => b.name)).toEqual(["Warfarin Sodium 4 MG Oral Tablet"]);
    expect(s.inrSummary.value).toBe("INR 2.7");
    expect(s.inrSummary.loinc).toBe("6301-6");
    expect(s.medications.map((m) => m.name)).toEqual(expect.arrayContaining(["diphenhydrAMINE Hydrochloride 25 MG Oral Tablet", "lisinopril 20 MG Oral Tablet"]));
    expect(s.surgeries[0]?.jointTag).toBe("Right Hip");
    expect(s.bloodThinnerSafety.level).toBe("critical");
    const a = answerSpecialtySnapshotQuestion("elderly-fall", "On blood thinners?", s);
    const text = a.answer + a.bullets.map((b) => b.text).join(" ");
    expect(text).toContain("Warfarin");
    expect(text).not.toContain("Aspirin 81 mg");
  });

  it("OB/GYN pulls live hemoglobin trend and blood type/Rh, and marks absent domains not documented", () => {
    const s = suite.obgyn.snapshot;
    expect(s.hemoglobin.valueDisplay).toBe("10.4 g/dL");
    expect(s.hemoglobin.previousDisplay).toBe("11.6 g/dL");
    expect(s.hemoglobin.deltaText).toBe("Δ −1.2 g/dL");
    expect(s.hemoglobin.loinc).toBe("718-7");
    expect(s.bloodType.rhNegative).toBe(true);
    expect(s.lmp.date).toBe("Not documented");
    expect(s.tvus.headline).toBe("Not documented");
    expect(s.papSmear.cytology).toBe("Not documented");
  });

  it("pediatrics pulls live immunizations, weight, allergy, active med and X-rays", () => {
    const s = suite.pediatrics.snapshot;
    expect(s.patient.age).toBe(6);
    expect(s.vaccinations.pills.map((p) => p.vaccine)).toEqual(expect.arrayContaining(["DTaP", "MMR", "Influenza"]));
    expect(s.vaccinations.pills.find((p) => p.vaccine === "Influenza")?.status).toBe("due");
    expect(s.weightAllergiesMeds.weightKg).toBe(21.5);
    expect(s.weightAllergiesMeds.allergy.substance).toBe("Penicillin V");
    expect(s.weightAllergiesMeds.activeMed.name).toMatch(/albuterol/);
    expect(s.xrays[0]?.title).toBe("Plain X-ray of forearm");
    expect(s.xrays[0]?.evidence.provenance).toMatchObject({ resourceType: "Procedure", fhirId: "xr-1" });
  });

  it("falls back to the synthetic chart per specialty when no live patient matches", () => {
    const s = assembleLiveSpecialtySuite([peds], pgUp, { asOf: AS_OF });
    expect(s["chest-pain"].dataSource).toBe(SYNTHETIC_FALLBACK_LABEL);
    expect(s["chest-pain"].fallbackReason).toMatch(/No matching live patient/);
    expect(s["chest-pain"].snapshot.patient.name).toBe(buildSyntheticChestPainSnapshot().patient.name);
    expect(s["elderly-fall"].dataSource).toBe(SYNTHETIC_FALLBACK_LABEL);
    expect(s.pediatrics.dataSource).toBe(LIVE_POSTGRES_LABEL);
  });

  it("falls back cleanly when no live source is reachable", () => {
    const down: LiveSourceStatus[] = [{ source: "postgres", configured: true, reachable: false, detail: "down", patients: 0 }];
    const s = assembleLiveSpecialtySuite([], down, { asOf: AS_OF });
    for (const id of ["chest-pain", "elderly-fall", "obgyn", "pediatrics"] as const) {
      expect(s[id].dataSource).toBe(SYNTHETIC_FALLBACK_LABEL);
      expect(s[id].fallbackReason).toBe("No live FHIR source reachable");
    }
  });

  it("honors an explicitly requested patient and falls back if it is unknown", () => {
    const s = assembleLiveSpecialtySuite(all, pgUp, { asOf: AS_OF, patients: { pediatrics: "Testd Child", obgyn: "nobody" } });
    expect(s.pediatrics.patient?.name).toBe("Testd Child");
    expect(s.obgyn.dataSource).toBe(SYNTHETIC_FALLBACK_LABEL);
    expect(s.obgyn.fallbackReason).toMatch(/Requested patient not found/);
  });

  it("builders work directly on a chart", () => {
    expect(buildLiveChestPainSnapshot(chest, AS_OF).ntProbnp.loinc).toBe("33762-6");
    expect(buildLiveElderlyFallSnapshot(elderly, AS_OF).inrSummary.value).toBe("INR 2.7");
    expect(buildLiveObgynSnapshot(ob, AS_OF).hemoglobin.hctDisplay).toBe("Hct 31.8%");
    expect(buildLivePediatricsSnapshot(peds, AS_OF).weightAllergiesMeds.weightLb).toBeCloseTo(47.4, 1);
  });
});

describe("external OpenEMR / OpenMRS FHIR R4 sources", () => {
  it("derives FHIR bases from configured transfer targets", () => {
    const cfgs = externalFhirConfigs({ TRANSFER_OPENEMR_URL: "http://localhost:8300/apis/default", TRANSFER_OPENMRS_URL: "http://localhost:8400/openmrs" });
    expect(cfgs.map((c) => c.base)).toEqual(["http://localhost:8300/apis/default/fhir", "http://localhost:8400/openmrs/ws/fhir2/R4"]);
  });

  it("uses reachable OpenEMR FHIR patients and survives an unreachable OpenMRS", async () => {
    const fetchImpl = (async (url: string) => {
      if (url.includes("8400")) throw new Error("fetch failed");
      const bundle = (entries: Record<string, unknown>[]) => ({ ok: true, json: async () => ({ resourceType: "Bundle", entry: entries.map((resource) => ({ resource })) }) });
      if (url.includes("/Patient?")) return bundle([{ resourceType: "Patient", id: "oemr-1", name: [{ given: ["Teste"], family: "Openemr" }], birthDate: "1958-01-01", gender: "male" }]);
      if (url.includes("/Observation?")) return bundle([obs("oemr-ntp", "33762-6", "NT-proBNP", 900, "pg/mL", "2026-12-01").resource]);
      return bundle([]);
    }) as unknown as typeof fetch;
    const suite = await loadLiveSpecialtySuite({
      asOf: AS_OF,
      fetchImpl,
      env: { SNAPSHOT_OPENEMR_FHIR_URL: "http://localhost:8300/apis/default/fhir", SNAPSHOT_OPENMRS_FHIR_URL: "http://localhost:8400/openmrs/ws/fhir2/R4" },
    });
    expect(suite.sources.find((s) => s.source === "openemr")?.reachable).toBe(true);
    expect(suite.sources.find((s) => s.source === "openmrs")?.reachable).toBe(false);
    expect(suite["chest-pain"].dataSource).toBe("Live FHIR R4 / OpenEMR");
    expect(suite["chest-pain"].snapshot.ntProbnp.latest?.value).toBe(900);
    expect(suite["chest-pain"].snapshot.ntProbnp.latest?.evidence.sourceEhr).toBe("OpenEMR");
  });

  it("falls back to synthetic charts when the database is unreachable", async () => {
    const suite = await loadLiveSpecialtySuite({ env: { DATABASE_URL: "postgresql://nobody:nobody@127.0.0.1:1/none" }, timeoutMs: 1500 });
    expect(suite.sources.find((s) => s.source === "postgres")?.reachable).toBe(false);
    expect(suite["chest-pain"].dataSource).toBe(SYNTHETIC_FALLBACK_LABEL);
  });
});

describe("provider-first specialty Q&A layout", () => {
  const cases: [SpecialtySnapshotId, string, RegExp][] = [
    ["chest-pain", "Chest Pain Workup", /Chest pain workup/],
    ["chest-pain", "Last NT-proBNP?", /NT-proBNP 1,480 pg\/mL/],
    ["elderly-fall", "Fall & Beers Review", /Fall workup/],
    ["elderly-fall", "PT & OT notes?", /walker/i],
    ["obgyn", "OB/GYN Summary", /OB\/GYN — O-Negative/],
    ["obgyn", "Last TVUS?", /2\.4 cm R Ovarian Cyst/],
    ["pediatrics", "Pediatric Summary", /Vaccinations/],
    ["pediatrics", "Prior X-rays?", /Radius/],
  ];
  it.each(cases)("%s · %s returns a structured view with headline and citations", (specialty, q, re) => {
    const a = answerSpecialtySnapshotQuestion(specialty, q);
    expect(a.view).toBeDefined();
    expect(renderResponseText(a)).toMatch(re);
    expect(a.view!.headline.length).toBeLessThan(120);
    const cites = [...a.view!.citations, ...(a.view!.rows ?? []).flatMap((r) => r.citations)];
    expect(cites.length).toBeGreaterThan(0);
    for (const x of cites) expect(x.itemId).toMatch(/^snap-/);
    for (const x of cites) expect(x.label.length).toBeLessThanOrEqual(8);
    expect(renderResponseText(a)).not.toMatch(/\bBMP\b/);
  });

  it("chest pain NT-proBNP view shows the HIGH flag, date and delta line", () => {
    const v = answerSpecialtySnapshotQuestion("chest-pain", "What is the last NT-proBNP?").view!;
    expect(v.flag).toBe("HIGH");
    expect(v.qualifier).toBe("LOINC 33762-6");
    expect(v.date).toBe("Dec 20, 2026");
    expect(v.lines?.[0]).toMatch(/\+860 pg\/mL from prior 620 pg\/mL/);
  });

  it.each([
    ["pediatrics", "What was the most recent hemoglobin A1c?"],
    ["obgyn", "What were the colonoscopy results?"],
    ["elderly-fall", "What did the MRI brain show?"],
    ["chest-pain", "Any CT abdomen results?"],
  ] as [SpecialtySnapshotId, string][])("%s keeps abstention for %s in the provider-first view", (specialty, q) => {
    const a = answerSpecialtySnapshotQuestion(specialty, q);
    expect(a.answer).toMatch(/^Not documented in the available chart\./);
    expect(a.view?.headline).toBe("Not documented in the available chart.");
    expect(a.view?.tone).toBe("muted");
    expect(a.citations).toEqual([]);
    expect(renderResponseText(a)).not.toMatch(/workup|Instant Snapshot/i);
  });

  it("live snapshots answer in the same provider-first layout", () => {
    const suite = assembleLiveSpecialtySuite(all, pgUp, { asOf: AS_OF });
    const a = answerSpecialtySnapshotQuestion("chest-pain", "Last NT-proBNP?", suite["chest-pain"].snapshot);
    expect(a.view?.headline).toBe("NT-proBNP 1,646.7 pg/mL");
    expect(a.view?.qualifier).toBe("LOINC 33762-6");
    const p = answerSpecialtySnapshotQuestion("pediatrics", "Pediatric Summary", suite.pediatrics.snapshot);
    expect(p.view?.rows?.some((r) => /Weight 21.5 kg/.test(r.title))).toBe(true);
    const o = answerSpecialtySnapshotQuestion("obgyn", "What was the most recent hemoglobin A1c?", suite.obgyn.snapshot);
    expect(o.view?.headline).toBe("Not documented in the available chart.");
  });
});

describe("live end-to-end against local Postgres", () => {
  it("builds live snapshots from the local Postgres canonical FHIR store when reachable", async () => {
    const suite = await loadLiveSpecialtySuite({ asOf: AS_OF });
    const pg = suite.sources.find((s) => s.source === "postgres");
    if (!pg?.reachable) return; // no local DB in this environment
    const cp = suite["chest-pain"];
    if (cp.live) {
      expect(cp.dataSource).toMatch(/^Live FHIR R4 \/ /);
      expect(["33762-6", "33763-4", "30934-4"]).toContain(cp.snapshot.ntProbnp.loinc);
      expect(cp.snapshot.ntProbnp.latest?.evidence.provenance.kind).toBe("fhir");
    }
    for (const id of ["elderly-fall", "obgyn", "pediatrics"] as const) {
      expect([LIVE_POSTGRES_LABEL, "Live FHIR R4 / OpenEMR", "Live FHIR R4 / OpenMRS", SYNTHETIC_FALLBACK_LABEL]).toContain(suite[id].dataSource);
    }
  });
});
