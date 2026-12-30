// Safety panel adapter tests: Encounter.reasonCode extraction and the FHIR -> safety panel adapter.
// Synthetic data only.
import { describe, expect, it } from "vitest";
import {
  buildSafetyPanelView,
  chartDocsFromFhir,
  chiefComplaintFromEncounters,
  docsFromOcrPages,
  identityHeader,
  type EncounterLike,
} from "./fhir-adapter";
import { complaintFromEncounterNote } from "./load";
import { complaintGroups } from "./complaint";

const enc = (id: string, start: string, status: string, reasonCode?: unknown): EncounterLike => ({
  id,
  status,
  period: { start },
  ...(reasonCode ? { reasonCode } : {}),
});

describe("Encounter.reasonCode extraction", () => {
  it("reads reasonCode[].text", () => {
    const c = chiefComplaintFromEncounters([enc("e1", "2026-12-20", "finished", [{ text: "Chest pain" }])], "2026-12-25");
    expect(c).toMatchObject({ text: "Chest pain", encounterId: "e1", field: "reasonCode.text", basis: "latest" });
  });

  it("falls back to reasonCode[].coding[].display", () => {
    const c = chiefComplaintFromEncounters(
      [enc("e1", "2026-12-20", "finished", [{ coding: [{ code: "29857009", display: "Chest pain (finding)" }] }])],
      "2026-12-25",
    );
    expect(c).toMatchObject({ text: "Chest pain (finding)", field: "reasonCode.coding.display" });
  });

  it("prefers text over coding display and joins several reasons", () => {
    const c = chiefComplaintFromEncounters(
      [enc("e1", "2026-12-20", "finished", [{ text: "Fall", coding: [{ display: "Fall on same level" }] }, { coding: [{ display: "Head injury" }] }])],
      "2026-12-25",
    );
    expect(c?.text).toBe("Fall; Head injury");
  });

  it("picks the latest encounter when several exist", () => {
    const c = chiefComplaintFromEncounters(
      [
        enc("old", "2024-01-01", "finished", [{ text: "Sore throat" }]),
        enc("new", "2026-11-02", "finished", [{ text: "Vaginal bleeding" }]),
        enc("mid", "2025-06-01", "finished", [{ text: "Refill" }]),
      ],
      "2026-12-25",
    );
    expect(c).toMatchObject({ text: "Vaginal bleeding", encounterId: "new", basis: "latest" });
  });

  it("prefers an active encounter, then one that started today", () => {
    const active = chiefComplaintFromEncounters(
      [enc("done", "2026-12-24", "finished", [{ text: "Refill" }]), enc("now", "2026-12-20", "in-progress", [{ text: "Syncope" }])],
      "2026-12-25",
    );
    expect(active).toMatchObject({ text: "Syncope", basis: "active" });
    const today = chiefComplaintFromEncounters(
      [enc("older", "2026-12-01", "finished", [{ text: "Refill" }]), enc("t", "2026-12-25T08:00:00Z", "finished", [{ text: "Flank pain" }])],
      "2026-12-25",
    );
    expect(today).toMatchObject({ text: "Flank pain", basis: "today" });
  });

  it("does not use an older encounter's reason when the latest has none", () => {
    const c = chiefComplaintFromEncounters(
      [enc("old", "2024-01-01", "finished", [{ text: "Chest pain" }]), enc("new", "2026-11-02", "finished")],
      "2026-12-25",
    );
    expect(c).toBeNull();
  });

  it("ignores entered-in-error encounters and returns null with no encounters", () => {
    expect(chiefComplaintFromEncounters([], "2026-12-25")).toBeNull();
    const c = chiefComplaintFromEncounters(
      [enc("ok", "2026-01-01", "finished", [{ text: "Knee pain" }]), enc("bad", "2026-12-01", "entered-in-error", [{ text: "Stroke" }])],
      "2026-12-25",
    );
    expect(c?.text).toBe("Knee pain");
  });

  it("reads the Chief Complaint of a note from the same encounter when reasonCode is missing", () => {
    const note = (encId: string, cc: string) => ({
      resourceType: "DocumentReference",
      fhirId: "n-" + encId,
      resource: {
        context: { encounter: [{ reference: "Encounter/" + encId }] },
        content: [{ attachment: { data: Buffer.from("# Chief Complaint\n- " + cc + "\n\n# Allergies\nNo Known Allergies.\n").toString("base64") } }],
      },
    });
    const encounters = [enc("old", "2024-01-01", "finished"), enc("new", "2026-11-02", "finished")];
    expect(complaintFromEncounterNote([note("old", "Chest pain"), note("new", "Ground level fall")], encounters, "2026-12-25")?.text).toBe("Ground level fall");
    expect(complaintFromEncounterNote([note("old", "Chest pain")], encounters, "2026-12-25")).toBeNull();
    expect(complaintFromEncounterNote([note("new", "No complaints.")], encounters, "2026-12-25")).toBeNull();
  });
});

const who = { name: "Jane M. Roe", dob: "1990-02-03", mrns: ["A-100"] };

describe("safety panel adapter", () => {
  const resources = [
    {
      resourceType: "AllergyIntolerance",
      fhirId: "a1",
      resource: { code: { text: "Penicillin" }, reaction: [{ manifestation: [{ text: "Hives" }] }], clinicalStatus: { coding: [{ code: "active" }] } },
    },
    { resourceType: "MedicationRequest", fhirId: "m1", resource: { status: "active", authoredOn: "2026-10-01", medicationCodeableConcept: { text: "Warfarin 5 mg oral tablet" } } },
    { resourceType: "MedicationRequest", fhirId: "m2", resource: { status: "active", authoredOn: "2026-10-01", medicationCodeableConcept: { text: "Ibuprofen 600 mg oral tablet" } } },
    { resourceType: "MedicationRequest", fhirId: "m3", resource: { status: "completed", authoredOn: "2020-01-01", medicationCodeableConcept: { text: "Amoxicillin 500 mg capsule" } } },
    { resourceType: "MedicationRequest", fhirId: "m4", resource: { status: "stopped", authoredOn: "2026-11-01", medicationCodeableConcept: { text: "Apixaban 5 mg tablet" } } },
    { resourceType: "Observation", fhirId: "o1", resource: { effectiveDateTime: "2026-12-01", code: { text: "INR" }, valueQuantity: { value: 2.9 } } },
    { resourceType: "Observation", fhirId: "o2", resource: { effectiveDateTime: "2026-12-01", code: { text: "Creatinine" }, valueQuantity: { value: 1.4, unit: "mg/dL" } } },
    { resourceType: "Procedure", fhirId: "p1", resource: { performedDateTime: "2019-05-01", code: { text: "Right total knee arthroplasty" } } },
    {
      resourceType: "DocumentReference",
      fhirId: "d1",
      resource: {
        date: "2026-12-10",
        type: { text: "Progress note" },
        content: [{ attachment: { data: Buffer.from("# Code Status\nDNR / DNI per POLST\n\n# Assessment\nStable.\n").toString("base64") } }],
      },
    },
  ];
  const docs = chartDocsFromFhir({ who, dob: who.dob, resources });

  it("writes identity headers the identity check accepts (MM/DD/YYYY)", () => {
    expect(identityHeader({ name: "Jane M. Roe", dob: "1990-02-03", mrn: "A-100" })).toBe("Patient: Jane M. Roe   DOB: 02/03/1990   MRN: A-100");
    expect(buildSafetyPanelView(docs, who, null).identityWarning).toBeNull();
  });

  it("shows code status and allergies from FHIR and notes", () => {
    const p = buildSafetyPanelView(docs, who, null);
    expect(p.codeStatus.facts.map((f) => f.text)).toContain("DNR / DNI per POLST");
    expect(p.allergies.facts.map((f) => f.text)).toContain("Penicillin — Hives");
  });

  it("lists only current medications and records stopped ones", () => {
    const p = buildSafetyPanelView(docs, who, null);
    expect(p.medications.list.map((f) => f.text).sort()).toEqual(["Ibuprofen 600 mg oral tablet", "Warfarin 5 mg oral tablet"]);
    expect(docs.some((d) => d.doc_id === "MedicationStopped/fhir")).toBe(true);
  });

  it("pulls complaint-triggered facts for a matching chief complaint only", () => {
    const fall = buildSafetyPanelView(docs, who, { text: "Ground-level fall at home", source: "Encounter/e1" });
    expect(fall.chiefComplaint).toBe("Ground-level fall at home");
    expect(fall.complaint?.topics.map((t) => t.topic)).toEqual(expect.arrayContaining(["inr", "joint_implant"]));
    expect(fall.complaint?.topics.find((t) => t.topic === "inr")?.facts.map((f) => f.text)).toEqual(["INR: 2.9"]);
    expect(fall.complaint?.topics.find((t) => t.topic === "joint_implant")?.facts.map((f) => f.text)).toEqual(["Right total knee arthroplasty"]);
    const refill = buildSafetyPanelView(docs, who, { text: "Medication refill", source: null });
    expect(refill.complaint).toBeNull();
    expect(refill.chiefComplaint).toBe("Medication refill");
  });

  it("returns a non-null identityWarning and hides a mismatched scanned page", () => {
    const other = docsFromOcrPages("OCR/other-fax.pdf", "Scanned document (OCR)", "2026-12-12", [
      { page: 1, lines: ["OUTSIDE CLINIC FAX", "Patient: SMITH, JOHN   DOB: 07/04/1980   MRN: Z-999", "ALLERGIES", "Sulfa - rash"] },
    ]);
    const p = buildSafetyPanelView([...docs, other], who, null);
    expect(p.identityWarning).not.toBeNull();
    expect(p.identityWarning).toMatch(/other-fax\.pdf page 1/);
    expect(p.allergies.facts.map((f) => f.text).join(" ")).not.toMatch(/Sulfa/);
  });

  it("keeps a scanned page for the same patient", () => {
    const same = docsFromOcrPages("OCR/same-fax.pdf", "Scanned document (OCR)", "2026-12-12", [
      { page: 1, lines: ["OUTSIDE CLINIC FAX", "Patient: ROE, JANE M   DOB: 02/03/1990   MRN: A-100", "", "ALLERGIES", "Latex - contact dermatitis"] },
    ]);
    const p = buildSafetyPanelView([...docs, same], who, null);
    expect(p.identityWarning).toBeNull();
    expect(p.allergies.facts.map((f) => f.text).join(" ")).toMatch(/Latex/);
  });
});

describe("complaint groups (documents current behaviour from the audit)", () => {
  it("matches common complaints", () => {
    expect(complaintGroups("CP").map((g) => g.id)).toEqual(["chest_pain"]);
    expect(complaintGroups("Denies chest pain but fell").map((g) => g.id)).toEqual(["injury"]);
  });
});
