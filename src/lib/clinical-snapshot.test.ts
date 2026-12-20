import { describe, expect, it } from "vitest";
import {
  CHIEF_COMPLAINT_WORKUPS,
  SNAPSHOT_COMPATIBILITY,
  answerChestPainSnapshotQuestion,
  buildClinicalSnapshot,
  buildSyntheticChestPainInput,
  buildSyntheticChestPainSnapshot,
} from "./clinical-snapshot";
import { runClinicalSidebarChat } from "./clinical-ai";
import type { PatientClinicalContext } from "./clinical-chart";

const snap = buildSyntheticChestPainSnapshot();

describe("Chest Pain Instant Clinical Snapshot — workup definition", () => {
  it("defines the six chest-pain domains in order, with NT-proBNP (not BMP)", () => {
    const titles = CHIEF_COMPLAINT_WORKUPS["chest-pain"].domains.map((d) => d.title);
    expect(titles).toEqual([
      "Last Troponin",
      "Last NT-proBNP",
      "Last Echocardiogram",
      "Last Cardiac Catheterization",
      "Prior Surgeries & Procedures",
      "Active Blood Thinners",
    ]);
    expect(JSON.stringify(snap)).not.toMatch(/\bBMP\b|basic metabolic/i);
  });

  it("lists Epic, Oracle Health (Cerner), eCW, Veradigm, OpenEMR, OpenMRS and scanned fax OCR compatibility", () => {
    expect(SNAPSHOT_COMPATIBILITY.map((c) => c.sourceEhr)).toEqual([
      "Epic",
      "Oracle Health (Cerner)",
      "eClinicalWorks",
      "Veradigm",
      "OpenEMR",
      "OpenMRS",
      "Scanned Fax OCR",
    ]);
    for (const c of SNAPSHOT_COMPATIBILITY.slice(0, 6)) {
      expect(c.resources).toEqual(
        expect.arrayContaining(["Observation", "DiagnosticReport", "Procedure", "MedicationRequest"]),
      );
    }
  });
});

describe("Chest Pain Instant Clinical Snapshot — FHIR + OCR extraction", () => {
  it("extracts the last hs-Troponin I with high flag, previous value, delta and Cerner provenance", () => {
    const t = snap.troponin;
    expect(t.assayLabel).toBe("hs-Troponin I");
    expect(t.loinc).toBe("89579-7");
    expect(t.latest?.display).toBe("42 ng/L");
    expect(t.latest?.flag).toBe("high");
    expect(t.previous?.display).toBe("18 ng/L");
    expect(t.intervalText).toBe("2h ago");
    expect(t.deltaText).toBe("Δ +24 ng/L");
    expect(t.trend).toBe("rising");
    expect(t.latest?.evidence.sourceEhr).toBe("Oracle Health (Cerner)");
    expect(t.latest?.evidence.sourceDetail).toBe("ED Lab");
    expect(t.latest?.evidence.provenance).toMatchObject({
      kind: "fhir",
      resourceType: "Observation",
      fhirId: "cerner-hstni-2026122009",
    });
    expect(t.latest?.evidence.provenance.snippet).toContain("89579-7");
  });

  it("extracts the last NT-proBNP (LOINC 33762-6) with high flag vs ref, previous value 6 mo ago and delta", () => {
    const n = snap.ntProbnp;
    expect(n.title).toBe("Last NT-proBNP");
    expect(n.loinc).toBe("33762-6");
    expect(n.latest?.display).toBe("1,480 pg/mL");
    expect(n.latest?.flag).toBe("high");
    expect(n.latest?.referenceText).toBe("< 125 pg/mL");
    expect(n.previous?.display).toBe("620 pg/mL");
    expect(n.intervalText).toBe("6 months ago");
    expect(n.deltaText).toBe("Δ +860 pg/mL");
    expect(n.latest?.evidence.sourceEhr).toBe("Oracle Health (Cerner)");
    expect(n.latest?.evidence.provenance).toMatchObject({ kind: "fhir", resourceType: "Observation" });
    expect(n.latest?.evidence.provenance.snippet).toContain("33762-6");
  });

  it("derives abnormal flags from the reference range when interpretation is missing", () => {
    const input = buildSyntheticChestPainInput();
    for (const src of input.fhir) delete src.resource.interpretation;
    const s = buildClinicalSnapshot(input);
    expect(s.troponin.latest?.flag).toBe("high");
    expect(s.ntProbnp.latest?.flag).toBe("high");
  });

  it("extracts the last echocardiogram from Epic DiagnosticReport", () => {
    const e = snap.echocardiogram;
    expect(e.headline).toBe("LVEF 45%");
    expect(e.headlineSub).toBe("mildly reduced");
    expect(e.relativeText).toBe("6 months ago");
    expect(e.findings.map((f) => f.text)).toEqual([
      "Inferior wall hypokinesis",
      "Mild mitral regurgitation",
      "No pericardial effusion",
    ]);
    expect(e.findings.find((f) => f.text === "Inferior wall hypokinesis")?.highlight).toBe(true);
    expect(e.findings.find((f) => f.text === "No pericardial effusion")?.highlight).toBe(false);
    expect(e.evidence[0]?.sourceEhr).toBe("Epic");
    expect(e.evidence[0]?.provenance).toMatchObject({ kind: "fhir", resourceType: "DiagnosticReport" });
  });

  it("extracts the last cardiac catheterization with vessel/stent summary from Epic Cath Lab", () => {
    const c = snap.cardiacCath;
    expect(c.headline).toBe("85% proximal RCA stenosis → DES placed");
    expect(c.relativeText).toBe("14 months ago");
    expect(c.findings.map((f) => f.text)).toEqual([
      "40% mid-LAD non-obstructive plaque",
      "Preserved TIMI-3 flow",
    ]);
    expect(c.evidence[0]?.sourceEhr).toBe("Epic");
    expect(c.evidence[0]?.sourceDetail).toBe("Cath Lab");
  });

  it("extracts prior surgeries chronologically from Epic + eClinicalWorks and de-duplicates the OCR copy", () => {
    expect(snap.surgeries.map((s) => [s.name, s.evidence.sourceEhr])).toEqual([
      ["PCI with DES to proximal RCA", "Epic"],
      ["Laparoscopic cholecystectomy", "eClinicalWorks"],
      ["Right inguinal hernia repair", "eClinicalWorks"],
    ]);
    expect(snap.surgeries[0]?.relativeText).toBe("14 months ago");
    expect(snap.surgeries[0]?.cardiac).toBe(true);
    expect(snap.surgeries[1]?.date.slice(0, 4)).toBe("2019");
    expect(snap.surgeries[2]?.date.slice(0, 4)).toBe("2014");
  });

  it("extracts active blood thinners from Epic MedicationRequest and the scanned cardiology fax OCR", () => {
    expect(snap.bloodThinners.map((b) => [b.name, b.sig, b.evidence.sourceEhr])).toEqual([
      ["Apixaban (Eliquis)", "5 mg PO BID", "Epic"],
      ["Clopidogrel (Plavix)", "75 mg PO daily", "Epic"],
      ["Aspirin", "81 mg PO daily", "Scanned Fax OCR"],
    ]);
    const apix = snap.bloodThinners[0]!;
    expect(apix.drugClass).toBe("DOAC");
    expect(apix.indication).toBe("Paroxysmal atrial fibrillation");
    expect(apix.lastFilledText).toBe("last filled 12 days ago");
    expect(apix.warning).toMatch(/Active DOAC.*bleeding risk.*reversal/);
    expect(snap.bloodThinnerSafety?.level).toBe("critical");
    expect(snap.bloodThinnerSafety?.text).toMatch(/bleeding risk/);
  });

  it("links OCR-derived blood thinners to the exact fax page and line", () => {
    const asa = snap.bloodThinners.find((b) => b.name === "Aspirin")!;
    const p = asa.evidence.provenance;
    expect(p.kind).toBe("ocr");
    if (p.kind !== "ocr") throw new Error("expected OCR provenance");
    expect(p.page).toBe(1);
    expect(p.pageLines[p.lineStart - 1]).toContain("Aspirin 81 mg PO daily");
    expect(p.section).toBe("ACTIVE MEDICATIONS");
    expect(asa.evidence.sourceDetail).toBe("Outpatient Cardiology");
  });

  it("ignores stopped medications and non-active MedicationRequests", () => {
    const input = buildSyntheticChestPainInput();
    const clopi = input.fhir.find((s) => s.resource.id === "epic-medreq-clopidogrel")!;
    clopi.resource.status = "stopped";
    input.ocr[0]!.text = input.ocr[0]!.text.replace(
      "- Aspirin 81 mg PO daily",
      "- Aspirin 81 mg PO daily — stopped",
    );
    const s = buildClinicalSnapshot(input);
    expect(s.bloodThinners.map((b) => b.name)).toEqual(["Apixaban (Eliquis)"]);
  });

  it("tags every evidence item with a snap- id and a source EHR, and summarizes contributing sources", () => {
    expect(snap.evidence.length).toBeGreaterThanOrEqual(12);
    for (const e of snap.evidence) {
      expect(e.id.startsWith("snap-")).toBe(true);
      expect(e.provenance.snippet.length).toBeGreaterThan(0);
    }
    expect(snap.sources.map((s) => s.sourceEhr)).toEqual([
      "Epic",
      "Oracle Health (Cerner)",
      "eClinicalWorks",
      "Scanned Fax OCR",
    ]);
  });

  it("works on the same FHIR resources when they arrive from other EHRs (OpenEMR / OpenMRS / Veradigm)", () => {
    const input = buildSyntheticChestPainInput();
    for (const src of input.fhir) {
      if (src.sourceEhr === "Oracle Health (Cerner)") src.sourceEhr = "OpenMRS";
      if (src.sourceEhr === "Epic") src.sourceEhr = "OpenEMR";
      if (src.sourceEhr === "eClinicalWorks") src.sourceEhr = "Veradigm";
    }
    const s = buildClinicalSnapshot(input);
    expect(s.troponin.latest?.display).toBe("42 ng/L");
    expect(s.troponin.latest?.evidence.sourceEhr).toBe("OpenMRS");
    expect(s.ntProbnp.latest?.evidence.sourceEhr).toBe("OpenMRS");
    expect(s.echocardiogram.evidence[0]?.sourceEhr).toBe("OpenEMR");
    expect(s.surgeries.map((x) => x.evidence.sourceEhr)).toContain("Veradigm");
  });
});

describe("Chest Pain snapshot — sidebar chat answers", () => {
  const ids = new Set(snap.evidence.map((e) => e.id));

  it("answers the blood thinners before cath question with cited medications", () => {
    const a = answerChestPainSnapshotQuestion("Is this patient on blood thinners before cath?", snap);
    expect(a.answer).toMatch(/^Yes/);
    expect(a.answer).toContain("Apixaban (Eliquis) 5 mg PO BID");
    const text = a.bullets.map((b) => b.text).join("\n");
    expect(text).toContain("Clopidogrel (Plavix)");
    expect(text).toContain("Aspirin 81 mg PO daily");
    expect(text).toMatch(/DOAC/);
    for (const c of a.citations) expect(ids.has(c.itemId)).toBe(true);
  });

  it("compares last troponin and echo with citations to both", () => {
    const a = answerChestPainSnapshotQuestion("Compare last troponin and echo", snap);
    const text = a.bullets.map((b) => b.text).join("\n");
    expect(text).toContain("42 ng/L");
    expect(text).toContain("LVEF 45%");
    expect(a.citations.map((c) => c.itemId)).toEqual(
      expect.arrayContaining([
        snap.troponin.latest!.evidence.id,
        snap.echocardiogram.evidence[0]!.id,
      ]),
    );
  });

  it("summarizes all six domains for the Chest Pain Workup chip and never mentions BMP", () => {
    const a = answerChestPainSnapshotQuestion("Chest Pain Workup", snap);
    const text = a.answer + "\n" + a.bullets.map((b) => b.text).join("\n");
    for (const label of [
      "Last Troponin",
      "Last NT-proBNP",
      "Last Echocardiogram",
      "Last Cardiac Catheterization",
      "Prior Surgeries & Procedures",
    ]) {
      expect(text).toContain(label);
    }
    expect(text).toContain("1,480 pg/mL");
    expect(text).toContain("Apixaban");
    expect(text).not.toMatch(/\bBMP\b/);
  });

  it("routes snapshot requests through the sidebar chat entry point with resolvable citations", async () => {
    const ctx: PatientClinicalContext = {
      patientId: "p1",
      displayName: "Synthetic",
      mrn: "X",
      birthDate: null,
      gender: null,
      sourceSystem: "synthea",
      targetLabel: "OpenEMR",
      items: [],
    };
    const res = await runClinicalSidebarChat({
      question: "What is the last NT-proBNP?",
      context: ctx,
      conflicts: [],
      snapshot: "chest-pain",
    });
    expect(res.bullets[0]?.text).toContain("1,480 pg/mL");
    expect(res.citations.length).toBeGreaterThan(0);
    for (const c of res.citations) expect(ids.has(c.itemId)).toBe(true);
  });
});
