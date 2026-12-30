// Missing-data abstention + cardiology handoff synthesis for the deterministic FHIR sidebar engine.
// Synthetic data only.
import { describe, expect, it } from "vitest";
import { runClinicalSidebarChat, runDeterministicClinicalChat } from "./clinical-ai";
import type { ClinicalSourceItem, PatientClinicalContext } from "./clinical-chart";
import { buildOcrDocumentFromText } from "./clinical-ocr";
import {
  CHEST_PAIN_CARDIOLOGY_FAX_FILENAME,
  CHEST_PAIN_CARDIOLOGY_FAX_TEXT,
  type SpecialtySnapshotId,
} from "./clinical-snapshot";
import { renderResponseText } from "./clinical-stream";

const item = (
  p: Partial<ClinicalSourceItem> & Pick<ClinicalSourceItem, "id" | "category" | "title">,
): ClinicalSourceItem => ({
  citationLabel: p.title,
  source: "fhir",
  provenance: { kind: "fhir", resourceType: "Observation", fhirId: p.id, snippet: "{}" },
  ...p,
});

const marcus: PatientClinicalContext = {
  patientId: "marcus",
  displayName: "Marcus Vance",
  mrn: "MARCUS-V",
  birthDate: "1962-05-14",
  gender: "male",
  sourceSystem: "synthea",
  targetLabel: "OpenEMR / OpenMRS",
  items: [
    item({ id: "t2", category: "lab", title: "Troponin I.cardiac [Mass/volume] in Serum (hs-TnI)", valueText: "42 ng/L (HIGH)", date: "2026-12-20T09:40:00" }),
    item({ id: "t1", category: "lab", title: "Troponin I.cardiac [Mass/volume] in Serum (hs-TnI)", valueText: "18 ng/L", date: "2026-12-20T07:40:00" }),
    item({ id: "n1", category: "lab", title: "NT-proBNP [Mass/volume] in Serum or Plasma", valueText: "1480 pg/mL (HIGH)", date: "2026-12-20T09:40:00" }),
    item({ id: "cr1", category: "lab", title: "Creatinine [Mass/volume] in Serum or Plasma", valueText: "1.1 mg/dL", date: "2026-12-20T09:40:00" }),
    item({ id: "pr1", category: "problem", title: "Non-ST elevation myocardial infarction (NSTEMI)", status: "active", date: "2026-12-20" }),
    item({ id: "pr2", category: "problem", title: "Paroxysmal atrial fibrillation", status: "active", date: "2026-06-18" }),
    item({ id: "e1", category: "document", title: "Transthoracic echocardiogram (TTE)", valueText: "LVEF 45% (mildly reduced). Inferior wall hypokinesis. No pericardial effusion.", date: "2026-11-12" }),
    item({ id: "c1", category: "document", title: "Left heart catheterization with coronary angiography", valueText: "85% proximal RCA stenosis, treated with DES placement.", date: "2026-10-08" }),
    item({ id: "p1", category: "document", title: "PCI with drug-eluting stent (DES) to proximal RCA", date: "2026-10-08" }),
    item({ id: "m1", category: "medication", title: "Clopidogrel (Plavix) 75 mg oral tablet", status: "active", date: "2026-10-09", valueText: "Started 2026-10-09 post-PCI." }),
    item({ id: "m3", category: "medication", title: "Apixaban (Eliquis) 5 mg oral tablet", status: "active", date: "2026-09-02", valueText: "Adjusted 2026-09-02: continued apixaban 5 mg BID." }),
    item({ id: "m5", category: "medication", title: "Aspirin 81 mg oral tablet", status: "active", date: "2026-10-09", valueText: "Started 2026-10-09 after RCA stent." }),
    item({ id: "a1", category: "allergy", title: "Penicillin (rash / urticaria)", status: "active" }),
  ],
};

const arline: PatientClinicalContext = {
  ...marcus,
  patientId: "arline",
  displayName: "Arline Haley",
  items: [
    item({ id: "lab1", category: "lab", title: "Hemoglobin [Mass/volume] in Blood", valueText: "12.1 g/dL", date: "2025-03-01" }),
    item({ id: "alg1", category: "allergy", title: "Dander (animal)" }),
    item({ id: "doc1", category: "document", title: "Dental care (regime/therapy)", date: "2026-03-07" }),
    item({ id: "doc2", category: "document", title: "Dental care (regime/therapy)", date: "2025-09-07" }),
  ],
};

const emptyCtx: PatientClinicalContext = { ...marcus, patientId: "snap", items: [] };

async function ask(question: string, context: PatientClinicalContext, snapshot?: SpecialtySnapshotId) {
  const res = await runClinicalSidebarChat({
    question,
    context,
    conflicts: [],
    snapshot,
    forceDeterministic: true,
  });
  return { res, text: renderResponseText(res) };
}

const ABSTAIN = /not documented in the available chart/i;

describe("missing-data abstention on standard charts", () => {
  it.each([
    ["What did the MRI brain show?", marcus],
    ["What were the colonoscopy results?", arline],
    ["What was the most recent hemoglobin A1c?", marcus],
    ["Any CT abdomen results?", marcus],
    ["When was the last mammogram?", arline],
  ])("abstains for %s", async (q, ctx) => {
    const { res, text } = await ask(q, ctx);
    expect(text).toMatch(ABSTAIN);
    expect(text).not.toMatch(/Matched \d+ grounded|Clinical snapshot for|Found \d+/);
    expect(res.citations).toEqual([]);
  });

  it("does not treat plain hemoglobin as an A1c", async () => {
    const { text } = await ask("What was the most recent hemoglobin A1c?", arline);
    expect(text).toMatch(ABSTAIN);
    expect(text).not.toContain("12.1");
  });

  it("still returns genuinely matching records with citations", async () => {
    const { res, text } = await ask("What is the creatinine?", marcus);
    expect(text).toContain("1.1 mg/dL");
    expect(text).not.toContain("1480");
    expect(res.citations.map((c) => c.itemId)).toEqual(["cr1"]);
  });

  it("keeps the transfer-note drafter for explicit transfer note requests", () => {
    const det = runDeterministicClinicalChat("Draft a transfer note", marcus, []);
    expect(det.answer).toMatch(/Transfer Summary/);
  });
});

describe("missing-data abstention on specialty snapshot charts", () => {
  it.each([
    ["pediatrics", "What was the most recent hemoglobin A1c?"],
    ["pediatrics", "What did the MRI brain show?"],
    ["obgyn", "What was the most recent hemoglobin A1c?"],
    ["obgyn", "What were the colonoscopy results?"],
    ["elderly-fall", "What were the colonoscopy results?"],
    ["chest-pain", "Any CT abdomen results?"],
  ] as [SpecialtySnapshotId, string][])("%s abstains for %s", async (snapshot, q) => {
    const { res, text } = await ask(q, emptyCtx, snapshot);
    expect(text).toMatch(ABSTAIN);
    expect(text).not.toMatch(/Instant Snapshot|Workup for/);
    expect(res.citations).toEqual([]);
  });

  it.each([
    ["pediatrics", "Pediatric Summary", /Vaccinations/],
    ["pediatrics", "Prior X-rays?", /Radius/],
    ["obgyn", "OB/GYN Summary", /Blood Type/],
    ["obgyn", "Last TVUS?", /2\.4\s?cm/],
    ["elderly-fall", "PT & OT notes?", /walker/i],
    ["chest-pain", "Chest Pain Workup", /Troponin/],
  ] as [SpecialtySnapshotId, string, RegExp][])("%s still answers %s", async (snapshot, q, re) => {
    const { res, text } = await ask(q, emptyCtx, snapshot);
    expect(text).toMatch(re);
    expect(text).not.toMatch(ABSTAIN);
    expect(res.citations.length).toBeGreaterThan(0);
  });
});

describe("cardiology handoff / cardiac risk summary", () => {
  it.each([
    "Give a cardiology handoff summary of this patient's cardiac risk across the chart",
    "Write a cardiology handoff summary of this patient's cardiac risk",
  ])("synthesizes key cardiac findings for: %s", async (q) => {
    const { res, text } = await ask(q, marcus);
    expect(text).not.toMatch(/Transfer Summary/);
    for (const re of [/NSTEMI/, /42 ng\/L/, /\+24/, /NT-proBNP: 1480/, /LVEF 45%/, /RCA/, /DES|stent/i, /Apixaban/, /Penicillin/]) {
      expect(text).toMatch(re);
    }
    const ids = new Set(marcus.items.map((i) => i.id));
    expect(res.citations.length).toBeGreaterThan(0);
    for (const c of res.citations) expect(ids.has(c.itemId)).toBe(true);
    for (const b of res.bullets) for (const c of b.citations) expect(ids.has(c.itemId)).toBe(true);
  });
});

describe("outside cardiology fax OCR categories", () => {
  it("does not label clinic-note or surgical-history lines as medications", async () => {
    const ctx: PatientClinicalContext = {
      ...marcus,
      ocrDocument: buildOcrDocumentFromText(CHEST_PAIN_CARDIOLOGY_FAX_TEXT, CHEST_PAIN_CARDIOLOGY_FAX_FILENAME, "sample"),
    };
    const items = ctx.ocrDocument!.extractedItems;
    const cat = (re: RegExp) => items.find((i) => re.test(i.title))?.category;
    expect(cat(/Aspirin/)).toBe("medication");
    expect(cat(/Paroxysmal atrial fibrillation/)).toBe("document");
    expect(cat(/chest tightness/)).toBe("document");
    expect(cat(/PCI with DES/)).toBe("document");
    const { text } = await ask("What does the outside cardiology fax say about aspirin?", ctx);
    expect(text).toMatch(/aspirin/i);
    expect(text).toMatch(/81\s?mg/);
  });
});
