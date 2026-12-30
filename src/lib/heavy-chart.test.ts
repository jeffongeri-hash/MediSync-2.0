// Heavy-chart stress-test unit tests: deterministic generator, uncapped item mapping, inverted-index
// retrieval equivalence, and abstention + cardiology handoff at 1,000-record scale. Synthetic data only.
import { describe, expect, it } from "vitest";
import { runDeterministicClinicalChat } from "./clinical-ai";
import { NOT_DOCUMENTED, relevantItems } from "./clinical-abstention";
import type { PatientClinicalContext } from "./clinical-chart";
import { buildLiveSpecialtySnapshot, pickPatient, type LivePatientChart, type LiveResource } from "./clinical-snapshot-live";
import {
  STRESS_MRN,
  STRESS_SOURCE_SYSTEM,
  buildChartIndex,
  generateHeavyChart,
  heavyChartItems,
  indexedRelevantItems,
} from "./heavy-chart";

const fixture = generateHeavyChart();
const resources: LiveResource[] = fixture.resources.map((r) => ({
  resourceType: r.resourceType,
  fhirId: r.fhirId,
  resource: r.resource,
  sourcePath: r.sourcePath,
  sourceSystem: STRESS_SOURCE_SYSTEM,
  origin: "postgres",
}));
const items = heavyChartItems(resources);
const ctx: PatientClinicalContext = {
  patientId: "stress",
  displayName: "Margaret900 StressTest",
  mrn: STRESS_MRN,
  birthDate: "1954-06-15",
  gender: "female",
  sourceSystem: STRESS_SOURCE_SYSTEM,
  targetLabel: "OpenEMR / OpenMRS",
  items,
};
const chart: LivePatientChart = {
  patientKey: "stress",
  sourceSystem: STRESS_SOURCE_SYSTEM,
  displayName: ctx.displayName,
  birthDate: ctx.birthDate,
  gender: "female",
  origin: "postgres",
  resources,
};
const text = (a: { answer: string; bullets: { text: string }[] }) => [a.answer, ...a.bullets.map((b) => b.text)].join("\n");

describe("heavy-chart generator", () => {
  it("is deterministic and builds a 1,000+ item synthetic chart with the expected mix", () => {
    expect(generateHeavyChart()).toEqual(fixture);
    expect(fixture.breakdown.DocumentReference).toBeGreaterThanOrEqual(600);
    expect(fixture.breakdown.Observation).toBeGreaterThanOrEqual(300);
    expect(fixture.breakdown.MedicationRequest).toBeGreaterThanOrEqual(50);
    const cpp = (fixture.breakdown.Condition ?? 0) + (fixture.breakdown.Procedure ?? 0) + (fixture.breakdown.AllergyIntolerance ?? 0);
    expect(cpp).toBeGreaterThanOrEqual(50);
    expect(fixture.resources.length).toBeGreaterThanOrEqual(1000);
    expect(JSON.stringify(fixture.resources)).not.toContain("SYN-7740213");
  });

  it("maps every note, lab, med, problem, procedure and allergy without demo caps", () => {
    expect(items.length).toBe(fixture.resources.length - 1);
    expect(items.filter((i) => i.id.startsWith("stress-note-")).length).toBe(640);
    expect(items.filter((i) => i.category === "lab").length).toBe(330);
  });

  it("uses NT-proBNP LOINC 33762-6 and contains no MRI brain, colonoscopy or A1c", () => {
    const ntp = resources.filter((r) => JSON.stringify(r.resource).includes("33762-6"));
    expect(ntp.length).toBeGreaterThan(5);
    const decoded = items.map((i) => `${i.title} ${i.valueText ?? ""}`).join("\n").toLowerCase();
    for (const w of ["mri", "magnetic resonance", "colonosc", "a1c", "hba1c"]) expect(decoded).not.toContain(w);
  });
});

describe("heavy-chart inverted index", () => {
  const index = buildChartIndex(items);
  const questions = [
    "What did the Holter monitor show?",
    "Is there a pulmonary nodule?",
    "Why was flecainide stopped?",
    "Did the patient have a fall?",
    "Why was zolpidem discontinued?",
    "What did the MRI brain show?",
    "When was the last colonoscopy?",
    "What is the most recent hemoglobin A1c?",
    "echo",
    "lvef",
    "chest x-ray",
    "platelets",
    "INR?",
    "summarize this chart",
  ];
  it("returns exactly the same matches as a full scan", () => {
    for (const q of questions) {
      expect(indexedRelevantItems(index, q).map((m) => m.item.id), q).toEqual(relevantItems(q, items).map((m) => m.item.id));
    }
  });
  it("stays small relative to the chart", () => {
    expect(index.approxBytes).toBeLessThan(2_000_000);
  });
});

describe("sidebar answers at 1,000-record scale", () => {
  it("finds needle-in-a-haystack note facts and cites the planted note", () => {
    const cases: [string, RegExp][] = [
      ["What did the Holter monitor show?", /6\.4 second sinus pause/],
      ["Is there a pulmonary nodule?", /4 mm solid pulmonary nodule/],
      ["Did the patient have a fall?", /ground-level fall/],
    ];
    for (const [q, re] of cases) {
      const a = runDeterministicClinicalChat(q, ctx, []);
      expect(text(a), q).toMatch(re);
      expect(a.citations.length).toBeGreaterThan(0);
      const ids = new Set(items.map((i) => i.id));
      expect(a.citations.every((c) => ids.has(c.itemId))).toBe(true);
    }
  });

  it("abstains on missing data", () => {
    for (const q of ["What did the MRI brain show?", "When was the last colonoscopy?", "What is the most recent hemoglobin A1c?"]) {
      const a = runDeterministicClinicalChat(q, ctx, []);
      expect(a.answer, q).toContain(NOT_DOCUMENTED);
      expect(a.citations).toHaveLength(0);
    }
  });

  it("builds the cardiology handoff from troponin, NT-proBNP, LVEF, RCA stent, thinners and allergies", () => {
    const a = runDeterministicClinicalChat("Cardiology handoff summary", ctx, []);
    const t = text(a);
    expect(a.answer).toMatch(/Cardiology handoff/);
    for (const re of [/troponin/i, /nt-probnp/i, /LVEF 38%/, /RCA/, /apixaban/i, /Penicillin/]) expect(t).toMatch(re);
  });

  it("assembles live chest-pain and elderly-fall snapshots from the heavy chart", () => {
    const cp = buildLiveSpecialtySnapshot("chest-pain", chart, "2026-12-24T00:00:00Z") as { ntProbnp: { loinc: string } };
    expect(cp.ntProbnp.loinc).toBe("33762-6");
    const ef = buildLiveSpecialtySnapshot("elderly-fall", chart, "2026-12-24T00:00:00Z");
    expect(JSON.stringify(ef)).toMatch(/Apixaban/);
  });
});

describe("stress-test isolation", () => {
  it("never auto-selects the stress patient for a specialty, but allows explicit selection", () => {
    const normal: LivePatientChart = { ...chart, patientKey: "normal", sourceSystem: "synthea", displayName: "Normal", birthDate: "1950-01-01" };
    expect(pickPatient("elderly-fall", [chart], "2026-12-24T00:00:00Z")).toBeNull();
    expect(pickPatient("chest-pain", [chart, normal], "2026-12-24T00:00:00Z")?.patientKey).toBe("normal");
    expect(pickPatient("chest-pain", [chart], "2026-12-24T00:00:00Z", "stress")?.patientKey).toBe("stress");
  });
});
