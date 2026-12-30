// Regression tests for the Dec 25 safety-panel and complaint audit fixes. Synthetic data only.
import { describe, expect, it } from "vitest";
import { hiddenPagesWarning } from "./build-prompt";
import { searchChart, usableChart, type ChartDoc } from "./chart-search";
import { complaintGroups, topicFacts, topicsFor } from "./complaint";
import { safetyPanel } from "./safety-panel";
import { docFromLines } from "./fhir-adapter";

const who = { name: "Jane M. Roe", dob: "1990-02-03", mrns: ["A-100"] };
let n = 0;
type Sec = [string, ...string[]];
const doc = (date: string, type: string, secs: Sec[], name = "ROE, JANE M", dob = "02/03/1990", mrn = "A-100"): ChartDoc => {
  const lines = ["CLINIC", type, "Patient: " + name + "   DOB: " + dob + "   MRN: " + mrn];
  const sections = [{ name: "HEADER", page: 1, line_start: 1, line_end: 3 }];
  for (const [h, ...b] of secs) {
    sections.push({ name: h.replace(/ /g, "_"), page: 1, line_start: lines.length + 1, line_end: lines.length + 1 + b.length });
    lines.push(h, ...b);
  }
  return { doc_id: "T" + ++n, type, date, pages: [{ page: 1, lines }], sections };
};
const ids = (cc: string) => complaintGroups(cc).map((g) => g.id);
const blocks = (docs: ChartDoc[]) => usableChart(docs, who).blocks;

describe("complaint wording that used to be missed", () => {
  it.each([
    ["GIB", "bleeding"], ["UGIB", "bleeding"], ["LGIB", "bleeding"], ["BRBPR", "bleeding"], ["bright red blood per rectum", "bleeding"],
    ["hematochezia", "bleeding"], ["bloody diarrhea", "bleeding"], ["hemoptysis", "bleeding"], ["bleeding", "bleeding"], ["hemorrhage", "bleeding"],
    ["ICH", "bleeding"], ["SDH", "bleeding"], ["brain bleed", "bleeding"], ["postmenopausal bleeding", "bleeding"], ["bleeding gums", "bleeding"],
    ["supratherapeutic INR", "bleeding"], ["Coumadin check", "bleeding"], ["blood thinner", "bleeding"],
    ["AKI", "kidney"], ["acute kidney injury", "kidney"], ["renal failure", "kidney"], ["CKD", "kidney"], ["elevated creatinine", "kidney"],
    ["contrast", "kidney"], ["CT with contrast", "kidney"], ["dialysis", "kidney"], ["oliguria", "kidney"], ["hyperkalemia", "kidney"],
    ["nephrolithiasis", "kidney"], ["renal colic", "kidney"],
    ["MRI", "implant_check"], ["pacemaker check", "implant_check"], ["ICD", "implant_check"], ["AICD", "implant_check"], ["device check", "implant_check"],
    ["joint replacement", "implant_check"], ["TKA", "implant_check"], ["hardware", "implant_check"],
    ["missed period", "vaginal_bleeding"], ["labor", "vaginal_bleeding"], ["preterm labor", "vaginal_bleeding"], ["preeclampsia", "vaginal_bleeding"],
    ["SAB", "vaginal_bleeding"], ["threatened abortion", "vaginal_bleeding"], ["decreased fetal movement", "vaginal_bleeding"], ["hyperemesis", "vaginal_bleeding"],
    ["PPROM", "vaginal_bleeding"], ["spotting", "vaginal_bleeding"],
    ["pre-op", "surgery_blood"], ["preoperative", "surgery_blood"], ["scheduled surgery", "surgery_blood"], ["transfusion", "surgery_blood"],
    ["anemia", "surgery_blood"], ["low hemoglobin", "surgery_blood"],
    ["DOE", "chest_pain"], ["difficulty breathing", "chest_pain"], ["Afib", "chest_pain"], ["STEMI", "chest_pain"], ["ACS", "chest_pain"], ["heart attack", "chest_pain"],
    ["heart racing", "syncope"], ["blacked out", "syncope"], ["LOC", "syncope"],
    ["dysarthria", "stroke"], ["arm weakness", "stroke"], ["leg weakness", "stroke"], ["facial numbness", "stroke"],
    ["GLF", "injury"], ["falls", "injury"], ["fx", "injury"], ["broken hip", "injury"], ["lac", "injury"], ["GSW", "injury"], ["assault", "injury"],
    ["motor vehicle collision", "injury"],
    ["abd. pain", "abdominal_pain"], ["epigastric pain", "abdominal_pain"], ["stomach ache", "abdominal_pain"], ["suprapubic pain", "abdominal_pain"],
  ])("'%s' matches %s", (cc, id) => expect(ids(cc)).toContain(id));

  it("still matches the original wording", () => {
    expect(ids("CP")).toContain("chest_pain");
    expect(ids("Denies chest pain but fell")).toEqual(["injury"]);
    expect(ids("fall with chest pain")).toEqual(expect.arrayContaining(["chest_pain", "injury"]));
  });
});

describe("negation and family history in the complaint", () => {
  it.each(["Not pregnant", "Pregnancy ruled out", "Negative pregnancy test", "r/o pregnancy ruled out"])("'%s' does not match pregnancy", (cc) => {
    expect(ids(cc)).not.toContain("vaginal_bleeding");
  });
  it("scopes a denial to its own item", () => {
    expect(ids("Denies SOB, chest pain")).toContain("chest_pain");
    expect(ids("No fall, knee pain")).toContain("joint");
    expect(ids("No fall, knee pain")).not.toContain("injury");
  });
  it("still drops a fully denied complaint", () => {
    expect(topicsFor("Denies chest pain")).toEqual([]);
  });
  it("ignores family history", () => {
    expect(ids("Family history of stroke")).toEqual([]);
    expect(ids("Mother had breast cancer, father had MI")).not.toContain("chest_pain");
  });
});

describe("false-positive abbreviations", () => {
  it.each([
    ["CP (cerebral palsy)", "chest_pain"],
    ["CVA tenderness", "stroke"],
    ["heat stroke", "stroke"],
    ["faint rash", "syncope"],
    ["emotional trauma", "injury"],
    ["Fall 2025 med review", "injury"],
    ["Postpartum depression", "vaginal_bleeding"],
    ["Postpartum visit", "vaginal_bleeding"],
  ])("'%s' does not match %s", (cc, id) => expect(ids(cc)).not.toContain(id));
});

describe("complaint fact lookups", () => {
  const facts = (docs: ChartDoc[], topic: "blood_type" | "pregnancy" | "cardiac_implant" | "joint_implant" | "kidney") =>
    topicFacts(blocks(docs), [topic]).map((f) => f.text);

  it("reads symbol blood types and ignores 'a positive' pregnancy tests", () => {
    expect(facts([doc("2026-01-01", "Blood bank", [["RESULT", "Blood type A+"]])], "blood_type").join(" ")).toContain("A+");
    expect(facts([doc("2026-01-01", "Blood bank", [["RESULT", "O-"]])], "blood_type").join(" ")).toContain("O-");
    expect(facts([doc("2026-01-01", "Lab", [["RESULT", "Pregnancy test a positive"]])], "blood_type")).toEqual([]);
    expect(facts([doc("2026-01-01", "Blood bank", [["RESULT", "Blood type O negative"]])], "blood_type").join(" ")).toContain("O negative");
  });

  it("keeps an earlier positive hCG when a later test is negative", () => {
    const t = facts([
      doc("2026-01-01", "Lab", [["RESULT", "Urine hCG positive"]]),
      doc("2026-03-01", "Lab", [["RESULT", "Pregnancy test negative, not pregnant"]]),
    ], "pregnancy").join(" | ");
    expect(t).toContain("hCG positive");
    expect(t).toContain("negative");
  });

  it("finds stents, AICD, PPM and spinal hardware, but not a future surgery", () => {
    const t = facts([
      doc("2025-01-01", "Cath", [["RESULT", "Stent placed in RCA"]]),
      doc("2024-01-01", "Note", [["HISTORY", "s/p PCI with stent"]]),
      doc("2023-01-01", "Note", [["HISTORY", "AICD implanted 2019"]]),
      doc("2022-01-01", "Note", [["HISTORY", "PPM in place"]]),
    ], "cardiac_implant").join(" | ");
    for (const s of ["Stent placed in RCA", "AICD", "PPM"]) expect(t).toContain(s);
    expect(facts([doc("2024-01-01", "Note", [["HISTORY", "s/p PCI with stent"]])], "cardiac_implant").join(" ")).toContain("s/p PCI with stent");
    const j = facts([
      doc("2026-01-01", "Ortho", [["PLAN", "Scheduled for right TKA next month"]]),
      doc("2020-01-01", "Spine", [["HISTORY", "Lumbar spinal hardware in place"]]),
    ], "joint_implant").join(" | ");
    expect(j).not.toContain("Scheduled for right TKA");
    expect(j).toContain("spinal hardware");
  });

  it("finds Cr and GFR shorthand", () => {
    const t = facts([doc("2026-01-01", "Lab", [["CHEMISTRY", "Cr 1.9", "GFR 32"]])], "kidney").join(" | ");
    expect(t).toContain("Cr 1.9");
    expect(t).toContain("GFR 32");
  });

  it("pulls INR, kidney, implants, pregnancy and blood type only when the complaint or question calls for them", () => {
    expect(topicsFor("medication refill")).toEqual([]);
    expect(topicsFor("medication refill", "Who is her doctor?")).toEqual([]);
    expect(topicsFor(undefined, "What is her INR?")).toEqual(["inr"]);
    const sent = searchChart([doc("2026-01-01", "Lab", [["COAG", "INR 2.4"]])], who, "Who is her doctor?", { chiefComplaint: "sore throat" });
    expect(sent.excerpts.filter((e) => e.why === "complaint")).toHaveLength(0);
  });
});

describe("code status", () => {
  const code = (docs: ChartDoc[]) => safetyPanel(docs, who, { asOf: "2026-12-25" }).codeStatus;
  it("does not read 'Not full code' as full code, and ignores family history", () => {
    const p = code([doc("2026-01-01", "Note", [["CODE STATUS", "Not full code"]]), doc("2026-01-02", "Note", [["HISTORY", "Father was DNR"]])]);
    expect(p.facts.map((f) => f.text)).not.toContain("Father was DNR");
    expect(p.facts.map((f) => f.text)).toContain("Not full code");
    expect(p.conflict ?? "").not.toMatch(/Full code vs/);
  });
  it.each(["Hospice", "Comfort care", "CMO", "Limited code", "Partial code", "DNH", "Do not hospitalize", "No resuscitation", "Not for resuscitation", "DNR revoked"])("recognizes '%s'", (c) => {
    expect(code([doc("2026-06-01", "Note", [["CODE STATUS", c]])]).facts.map((f) => f.text)).toContain(c);
  });
  it("flags DNR vs comfort care and DNR vs later DNR revoked", () => {
    expect(code([doc("2026-01-01", "POLST", [["CODE STATUS", "DNR"]]), doc("2026-02-01", "Note", [["CODE STATUS", "Comfort care"]])]).conflict).toMatch(/disagree/);
    expect(code([doc("2026-01-01", "Note", [["CODE STATUS", "DNR"]]), doc("2026-05-01", "Note", [["CODE STATUS", "DNR revoked"]])]).conflict).toMatch(/revocation/);
  });
  it("notes a directive older than 2 years", () => {
    expect(code([doc("2023-01-01", "Note", [["CODE STATUS", "DNR"]])]).conflict).toMatch(/more than 2 years/);
    expect(code([doc("2026-01-01", "Note", [["CODE STATUS", "DNR"]])]).conflict).toBeNull();
  });
});

describe("allergies", () => {
  const al = (docs: ChartDoc[]) => safetyPanel(docs, who).allergies;
  it("flags 'No Known Allergies' beside an active allergy", () => {
    const p = al([doc("2026-01-01", "Note", [["ALLERGIES", "No Known Allergies."]]), doc("2025-01-01", "Allergy list", [["ALLERGIES", "Aspirin — angioedema"]])]);
    expect(p.conflict).toMatch(/no known allergies/i);
  });
  it("leaves out family history and resolved allergies", () => {
    const p = al([
      doc("2026-01-01", "Note", [["ALLERGIES", "Mother allergic to penicillin"]]),
      doc("2025-01-01", "Note", [["ALLERGIES", "Codeine — rash (resolved)"]]),
      doc("2024-01-01", "Note", [["ALLERGIES", "Latex — hives"]]),
    ]);
    const t = p.facts.map((f) => f.text).join(" | ");
    expect(t).not.toMatch(/Mother/);
    expect(t).not.toMatch(/Codeine/);
    expect(t).toContain("Latex");
  });
  it("catches prose allergies outside an allergy heading", () => {
    const p = al([
      doc("2026-01-01", "Note", [["HISTORY", "Sulfa: Stevens-Johnson syndrome"]]),
      doc("2025-01-01", "Note", [["HISTORY", "Latex: contact dermatitis"]]),
      doc("2024-01-01", "Note", [["ADVERSE REACTIONS", "Penicillin - rash"]]),
    ]);
    const t = p.facts.map((f) => f.text).join(" | ");
    expect(t).toContain("Sulfa: Stevens-Johnson");
    expect(t).toContain("Latex: contact dermatitis");
    expect(t).toContain("Penicillin - rash");
  });
  it("drops Synthea allergy noise", () => {
    const p = al([doc("2026-01-01", "Note", [["ALLERGIES", "Allergic disposition (finding)", "Patient has a history of acute allergic reaction (disorder).", "No Known Allergies."]])]);
    expect(p.facts.map((f) => f.text)).toEqual(["No Known Allergies."]);
    expect(p.conflict).toBeNull();
  });
});

describe("medication conflicts", () => {
  const meds = (docs: ChartDoc[]) => safetyPanel(docs, who).medications;
  it("does not flag basal + bolus insulin", () => {
    const m = meds([
      doc("2026-02-01", "Note", [["MEDICATIONS", "Insulin glargine 20 units nightly", "Metformin 500 mg daily"]]),
      doc("2026-01-01", "Note", [["MEDICATIONS", "Insulin lispro 6 units with meals", "Metformin 500 mg daily"]]),
    ]);
    expect(m.conflicts.filter((c) => /insulin/i.test(c.drug + (c.current?.text ?? "") + c.others.map((o) => o.text).join(" ")))).toEqual([]);
  });
  it("flags duplicate classes, anticoagulant combinations and QT combinations", () => {
    const drugs = (list: string[]) => meds([doc("2026-01-01", "Note", [["MEDICATIONS", ...list]])]).conflicts.map((c) => c.drug);
    expect(drugs(["Apixaban 5 mg BID", "Warfarin 5 mg daily"])).toContain("duplicate anticoagulant");
    expect(drugs(["Lisinopril 20 mg daily", "Losartan 50 mg daily"])).toContain("ACE inhibitor + ARB");
    expect(drugs(["Warfarin 5 mg daily", "Clopidogrel 75 mg daily"])).toContain("anticoagulant + antiplatelet");
    expect(drugs(["Apixaban 5 mg BID", "Ibuprofen 600 mg TID"])).toContain("anticoagulant + NSAID");
    expect(drugs(["Amiodarone 200 mg daily", "Citalopram 20 mg daily"])).toContain("QT-prolonging combination");
  });
  it("flags inline ON HOLD, discontinued headings, dose increases and stops of any drug", () => {
    const held = meds([doc("2026-01-01", "Note", [["MEDICATIONS", "Apixaban 5 mg BID (ON HOLD)", "Losartan 50 mg daily"]])]);
    expect(held.conflicts.some((c) => /apixaban/i.test(c.drug))).toBe(true);
    const disc = meds([doc("2026-02-01", "Note", [["MEDICATIONS", "Losartan 50 mg daily", "Metformin 500 mg daily"]]), doc("2026-03-01", "Note", [["DISCONTINUED MEDICATIONS", "Losartan 50 mg daily"]])]);
    expect(disc.conflicts.some((c) => c.drug === "losartan")).toBe(true);
    const inc = meds([doc("2026-01-01", "Note", [["MEDICATIONS", "Apixaban 5 mg BID"]]), doc("2026-02-01", "Note", [["PLAN", "Increase apixaban to 10 mg"]])]);
    expect(inc.conflicts.some((c) => c.others.some((o) => /Increase apixaban/.test(o.text)))).toBe(true);
    const stop = meds([doc("2026-01-01", "Note", [["MEDICATIONS", "Losartan 50 mg daily"]]), doc("2026-02-01", "Note", [["PLAN", "Stop losartan"]])]);
    expect(stop.conflicts.some((c) => c.others.some((o) => /Stop losartan/.test(o.text)))).toBe(true);
  });
  it("prefers the newest reconciled list over an older longer one", () => {
    const m = meds([
      doc("2026-03-01", "Note", [["MEDICATIONS", "Losartan 50 mg daily", "Metformin 500 mg daily"]]),
      doc("2026-01-01", "Note", [["MEDICATIONS", "Losartan 50 mg daily", "Metformin 500 mg daily", "Atorvastatin 40 mg nightly", "Aspirin 81 mg daily", "Omeprazole 20 mg daily"]]),
    ]);
    expect(m.list.map((f) => f.text)).toEqual(["Losartan 50 mg daily", "Metformin 500 mg daily"]);
  });
  it("cleans Synthea '12 HR' prefixes and sodium fluoride noise", () => {
    const m = meds([
      doc("2026-02-01", "Medication list", [["MEDICATIONS", "12 HR Hydrocodone Bitartrate 10 MG Extended Release Oral Capsule", "Lisinopril 10 mg oral tablet"]]),
      doc("2026-01-01", "Medication list", [["MEDICATIONS", "sodium fluoride 0.0272 mg/mg oral gel"]]),
    ]);
    expect(m.list.map((f) => f.text)).toContain("Hydrocodone Bitartrate 10 MG Extended Release Oral Capsule");
    expect(m.conflicts.some((c) => /sodium|fluoride/i.test(c.drug + c.others.map((o) => o.text).join(" ")))).toBe(false);
  });
});

describe("identityWarning", () => {
  it("is null when no page mismatched, even if no MRN was supplied", () => {
    const d = doc("2026-01-01", "Note", [["PLAN", "Return in one year."]]);
    expect(safetyPanel([d], { ...who, mrns: [] }).identityWarning).toBeNull();
    expect(hiddenPagesWarning({ ...usableChart([d], { ...who, mrns: [] }), excerpts: [] })).toBeNull();
  });
  it("summarizes long mismatch lists", () => {
    const others = Array.from({ length: 20 }, (_, i) => doc("2026-01-01", "Fax " + i, [["PLAN", "Other person."]], "SMITH, JOHN", "07/04/1980", "Z-999"));
    const w = safetyPanel([doc("2026-01-01", "Note", [["PLAN", "Ok"]]), ...others], who).identityWarning!;
    expect(w).toMatch(/\+ \d+ more pages/);
    expect(w.length).toBeLessThan(600);
  });
  it("keeps mismatched pages hidden, and near matches hidden unless DOB and MRN both match", () => {
    const other = doc("2026-01-01", "Fax", [["ALLERGIES", "Sulfa - hives"]], "SMITH, JOHN", "07/04/1980", "Z-999");
    const r = searchChart([other], who, "allergies");
    expect(r.hidden).toHaveLength(1);
    const nearNoMrn = doc("2026-01-01", "Fax", [["ALLERGIES", "Penicillin - rash"]], "ROE, JAME", "02/03/1990", "");
    expect(searchChart([nearNoMrn], who, "allergies").hidden).toHaveLength(1);
    const nearBoth = doc("2026-01-01", "Fax", [["ALLERGIES", "Penicillin - rash"]], "ROE, JAME", "02/03/1990", "A-100");
    expect(searchChart([nearBoth], who, "allergies").hidden).toHaveLength(0);
  });
  it("never treats an account number as a record number", () => {
    const d: ChartDoc = { doc_id: "ACCT", type: "Note", date: "2026-01-01", pages: [{ page: 1, lines: ["Patient: ROE, JANE M   DOB: 02/03/1990   Acct #: 5551", "PLAN", "Ok"] }], sections: [{ name: "HEADER", page: 1, line_start: 1, line_end: 1 }, { name: "PLAN", page: 1, line_start: 2, line_end: 3 }] };
    expect(searchChart([d], who, "plan").hidden).toEqual([]);
  });
});

describe("adapter still builds documents", () => {
  it("keeps headings", () => {
    const d = docFromLines("x", "Note", "2026-01-01", ["Patient: Jane M. Roe"], ["Allergies", "NKDA"]);
    expect(d.sections.some((s) => s.name === "ALLERGIES")).toBe(true);
  });
});
