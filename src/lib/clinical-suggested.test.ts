import { describe, expect, it } from "vitest";
import { answerSpecialtySnapshotQuestion } from "./clinical-snapshot";
import { answerSuggestedChartQuestion, detectSuggestedQuestion } from "./clinical-suggested";
import type { ClinicalSourceItem, PatientClinicalContext } from "./clinical-chart";

const item = (p: Partial<ClinicalSourceItem> & Pick<ClinicalSourceItem, "id" | "category" | "title">): ClinicalSourceItem => ({
  citationLabel: p.title,
  source: "fhir",
  provenance: { kind: "fhir", resourceType: "Observation", fhirId: p.id, snippet: "{}" },
  ...p,
});

const ctx: PatientClinicalContext = {
  patientId: "p1",
  displayName: "Arline Haley",
  mrn: "122C8884",
  birthDate: "2021-03-20",
  gender: "female",
  sourceSystem: "synthea",
  targetLabel: "OpenEMR 7",
  items: [
    item({ id: "lab1", category: "lab", title: "Hemoglobin [Mass/volume] in Blood", valueText: "12.1 g/dL", date: "2025-03-01" }),
    item({ id: "med1", category: "medication", title: "Albuterol 0.83 MG/ML Inhalation Solution", status: "completed" }),
    item({ id: "med2", category: "medication", title: "NDA020800 0.3 ML Epinephrine 1 MG/ML Auto-Injector", status: "active" }),
    item({ id: "alg1", category: "allergy", title: "Penicillin (rash)" }),
    item({ id: "doc1", category: "document", title: "Dental care (regime/therapy)", date: "2026-03-07" }),
  ],
};

const CHART_QUESTIONS: [string, string][] = [
  ["Last echo?", "echo"],
  ["Last troponin?", "troponin"],
  ["On blood thinners?", "blood_thinners"],
  ["Active allergies?", "allergies"],
  ["Medication list?", "meds"],
  ["Last NT-proBNP?", "ntprobnp"],
  ["Last cath & surgeries?", "cath_surgeries"],
];

describe("suggested chart questions", () => {
  it.each(CHART_QUESTIONS)("detects %s", (q, id) => {
    expect(detectSuggestedQuestion(q)).toBe(id);
  });

  it.each(CHART_QUESTIONS)("answers %s with a grounded, cited response", (q) => {
    const id = detectSuggestedQuestion(q)!;
    const a = answerSuggestedChartQuestion(id, ctx);
    // Provider-first: structured view, and the patient's name is never repeated in the answer.
    expect(a.view).toBeDefined();
    const shown = [a.answer, a.view!.headline, ...(a.view!.lines ?? []), ...(a.view!.rows ?? []).map((r) => r.title)].join(" ");
    expect(shown).not.toMatch(/Arline|Haley/);
    const labels = [...a.citations, ...(a.view!.rows ?? []).flatMap((r) => r.citations)].map((c) => c.label);
    for (const l of labels) expect(l).toMatch(/^(TTE|Lab|Cath|Med|Allergy|Problem|Proc|Report|Note|FHIR)$/);
    expect(a.answer).not.toMatch(/didn't understand|Clinical snapshot for/i);
    expect(a.citations.length).toBeGreaterThan(0);
  });

  it("says no echo is documented and cites checked sections", () => {
    const a = answerSuggestedChartQuestion("echo", ctx);
    expect(a.view!.headline).toBe("No echocardiogram documented");
    expect(a.view!.qualifier).toMatch(/^checked /);
    expect(a.citations.length).toBeGreaterThan(0);
  });

  it("reports no active blood thinners after checking the medication list", () => {
    const a = answerSuggestedChartQuestion("blood_thinners", ctx);
    expect(a.view!.headline).toBe("No active blood thinners");
    expect(a.view!.qualifier).toMatch(/checked \d+ meds/);
  });

  it("finds an active blood thinner with its citation", () => {
    const onWarfarin = {
      ...ctx,
      items: [...ctx.items, item({ id: "med3", category: "medication", title: "Warfarin 5 mg tablet", status: "active" })],
    };
    const a = answerSuggestedChartQuestion("blood_thinners", onWarfarin);
    expect(a.answer).toMatch(/^Yes/);
    expect(a.citations.map((c) => c.itemId)).toContain("med3");
  });
});

describe("suggested specialty questions", () => {
  const cases: ["chest-pain" | "elderly-fall" | "obgyn" | "pediatrics", string, RegExp][] = [
    ["chest-pain", "Last troponin?", /troponin/i],
    ["chest-pain", "Last NT-proBNP?", /NT-proBNP/i],
    ["chest-pain", "Last echo?", /echo/i],
    ["chest-pain", "On blood thinners?", /thinner|anticoag|apixaban|clopidogrel|aspirin/i],
    ["chest-pain", "Last cath & surgeries?", /cath|surg|procedure/i],
    ["elderly-fall", "On blood thinners?", /thinner|anticoag|warfarin|apixaban/i],
    ["elderly-fall", "Beers Criteria meds?", /beers/i],
    ["elderly-fall", "Prior hip/knee replacement?", /hip|knee|replacement/i],
    ["elderly-fall", "PT & OT notes?", /PT|OT|therapy/i],
    ["obgyn", "Blood type & Rh?", /blood type|rh/i],
    ["obgyn", "Last TVUS?", /ultrasound|TVUS/i],
    ["obgyn", "LMP & hemoglobin?", /LMP|hemoglobin/i],
    ["obgyn", "Pap & STI results?", /pap|sti/i],
    ["pediatrics", "Vaccines due?", /vaccin|immuniz/i],
    ["pediatrics", "Prior X-rays?", /x-ray|imaging|radi/i],
    ["pediatrics", "Weight & allergies?", /weight|allerg/i],
  ];
  it.each(cases)("%s: %s", (specialty, q, re) => {
    const a = answerSpecialtySnapshotQuestion(specialty, q);
    const text = a.answer + " " + a.bullets.map((b) => b.text).join(" ");
    expect(text).toMatch(re);
    expect(a.citations.length).toBeGreaterThan(0);
  });
});

it("does not mistake dental 'teeth' procedures for an echo", () => {
  const dental = {
    ...ctx,
    items: [
      ...ctx.items,
      item({ id: "doc2", category: "document", title: "Removal of subgingival plaque and calculus from all teeth using dental instrument (procedure)", date: "2026-03-07" }),
    ],
  };
  expect(answerSuggestedChartQuestion("echo", dental).view!.headline).toBe("No echocardiogram documented");
});

const marcus: PatientClinicalContext = {
  ...ctx,
  patientId: "marcus",
  displayName: "Marcus Vance",
  gender: "male",
  birthDate: "1962-05-14",
  items: [
    item({ id: "t2", category: "lab", title: "Troponin I.cardiac [Mass/volume] in Serum (hs-TnI)", valueText: "42 ng/L (HIGH)", date: "2026-12-20T09:40:00" }),
    item({ id: "t1", category: "lab", title: "Troponin I.cardiac [Mass/volume] in Serum (hs-TnI)", valueText: "18 ng/L", date: "2026-12-20T07:40:00" }),
    item({ id: "n1", category: "lab", title: "NT-proBNP [Mass/volume] in Serum or Plasma", valueText: "1480 pg/mL (HIGH)", date: "2026-12-20T09:40:00" }),
    item({ id: "e1", category: "document", title: "Transthoracic echocardiogram (TTE)", valueText: "LVEF 45% (mildly reduced). Inferior wall hypokinesis.", date: "2026-11-12" }),
    item({ id: "c1", category: "document", title: "Left heart catheterization with coronary angiography", valueText: "85% proximal RCA stenosis, treated with DES placement.", date: "2026-10-08" }),
    item({ id: "p1", category: "document", title: "PCI with drug-eluting stent (DES) to proximal RCA", date: "2026-10-08" }),
    item({ id: "p2", category: "document", title: "Exercise stress ECG (treadmill stress test)", date: "2026-08-14" }),
    item({ id: "p3", category: "document", title: "Laparoscopic cholecystectomy", date: "2019-04-11" }),
    item({ id: "m1", category: "medication", title: "Clopidogrel (Plavix) 75 mg oral tablet", status: "active", date: "2026-10-09", valueText: "Started 2026-10-09 post-PCI." }),
    item({ id: "m2", category: "medication", title: "Atorvastatin 80 mg oral tablet", status: "active", date: "2026-10-09", valueText: "Intensified 2026-10-09 from 40 mg to 80 mg." }),
    item({ id: "m3", category: "medication", title: "Apixaban (Eliquis) 5 mg oral tablet", status: "active", date: "2026-09-02", valueText: "Adjusted 2026-09-02: continued apixaban 5 mg BID." }),
    item({ id: "m4", category: "medication", title: "Metoprolol succinate 50 mg oral tablet", status: "active", date: "2025-10-22" }),
    item({ id: "m5", category: "medication", title: "Aspirin 81 mg oral tablet", status: "active", date: "2026-10-09", valueText: "Started 2026-10-09 after RCA stent." }),
  ],
};

describe("Marcus Vance positive cardiac answers", () => {
  const cases: [string, string][] = [
    ["Recent med changes?", "recent_med_changes"],
    ["Last echo & EF?", "echo"],
    ["Last troponin?", "troponin"],
    ["Last cath?", "last_cath"],
    ["Procedures in last 6 months?", "recent_procedures"],
    ["On blood thinners?", "blood_thinners"],
    ["Last NT-proBNP?", "ntprobnp"],
    ["Last cath & surgeries?", "cath_surgeries"],
  ];
  it.each(cases)("detects %s", (q, id) => {
    expect(detectSuggestedQuestion(q)).toBe(id);
  });

  it("reports positive troponin with delta and citation", () => {
    const a = answerSuggestedChartQuestion("troponin", marcus);
    expect(a.view!.headline).toBe("42 ng/L");
    expect(a.view!.flag).toBe("HIGH");
    expect(a.view!.date).toBe("Dec 20, 2026");
    expect(a.view!.lines).toEqual(["↑ +24 ng/L from prior 18 ng/L (same day)"]);
    expect(a.view!.citations.map((c) => c.label)).toContain("Lab");
    expect(a.citations.map((c) => c.itemId)).toContain("t2");
  });

  it("reports NT-proBNP", () => {
    const v = answerSuggestedChartQuestion("ntprobnp", marcus).view!;
    expect(v.headline).toBe("1,480 pg/mL");
    expect(v.flag).toBe("HIGH");
  });

  it("reports echo with LVEF 45% and findings", () => {
    const a = answerSuggestedChartQuestion("echo", marcus);
    expect(a.view!.headline).toBe("LVEF 45%");
    expect(a.view!.date).toBe("Nov 12, 2026");
    expect(a.view!.qualifier).toBe("mildly reduced");
    expect(a.view!.lines!.join(" ")).toMatch(/Inferior wall hypokinesis/);
    expect(a.view!.citations).toEqual([{ itemId: "e1", label: "TTE" }]);
    expect(a.answer).not.toMatch(/Marcus|2026-11-12/);
    expect(a.citations.map((c) => c.itemId)).toContain("e1");
  });

  it("reports last cath findings", () => {
    const a = answerSuggestedChartQuestion("last_cath", marcus);
    expect(a.view!.headline).toBe("85% prox RCA → DES");
    expect(a.view!.date).toBe("Oct 8, 2026");
    expect(a.citations.length).toBeGreaterThan(0);
  });

  it("lists only procedures within the last 6 months", () => {
    const a = answerSuggestedChartQuestion("recent_procedures", marcus);
    const rows = a.view!.rows!;
    const text = rows.map((r) => [r.title, r.date, r.detail].join(" ")).join(" | ");
    expect(a.view!.headline).toBe("4 procedures");
    expect(text).toMatch(/PCI Oct 8/);
    expect(text).toMatch(/Stress ECG Aug 14/);
    expect(text).toMatch(/Coronary cath Oct 8/);
    expect(text).toMatch(/TTE Nov 12/);
    expect(text).not.toMatch(/cholecystectomy/);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(a.citations.length).toBeGreaterThan(0);
  });

  it("excludes procedures older than 6 months by date filter", () => {
    const old = { ...marcus, items: marcus.items.filter((i) => i.id === "p3") };
    const a = answerSuggestedChartQuestion("recent_procedures", old);
    expect(a.view!.headline).toBe("No procedures in last 6 mo");
    expect(a.citations.length).toBeGreaterThan(0);
  });

  it("surfaces recent medication changes with change type and dates", () => {
    const a = answerSuggestedChartQuestion("recent_med_changes", marcus);
    const rows = a.view!.rows!;
    const text = rows.map((r) => [r.badge, r.title, r.date].join(" ")).join(" | ");
    expect(text).toMatch(/Started Clopidogrel \(Plavix\) 75 mg Oct 9/);
    expect(text).toMatch(/Intensified Atorvastatin 80 mg Oct 9/);
    expect(text).toMatch(/Adjusted Apixaban \(Eliquis\) 5 mg Sep 2/);
    expect(text).not.toMatch(/Metoprolol/);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(a.citations.map((c) => c.itemId)).toContain("m1");
  });

  it("reports no recent medication changes when all entries are older", () => {
    const old = { ...marcus, items: marcus.items.filter((i) => i.id === "m4") };
    const a = answerSuggestedChartQuestion("recent_med_changes", old);
    expect(a.view!.headline).toBe("No med changes in last 6 mo");
    expect(a.citations.length).toBeGreaterThan(0);
  });

  it("lists active blood thinners", () => {
    const a = answerSuggestedChartQuestion("blood_thinners", marcus);
    expect(a.view!.headline).toBe("Yes — 3 antithrombotics");
    const titles = a.view!.rows!.map((r) => r.title).join(" | ");
    expect(titles).toMatch(/Apixaban/);
    expect(titles).toMatch(/Clopidogrel/);
    expect(titles).toMatch(/Aspirin/);
  });
});
