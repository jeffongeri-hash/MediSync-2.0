import { describe, expect, it } from "vitest";
import { summarizeCapability } from "@/smart/capability";
import { buildWritePackage, type WriteItem } from "@/smart/writeback";
import { sourceSystemFor, serverLabel } from "@/smart/config";
import { ECW, EPIC, ORACLE, VERADIGM, profileForIss, writeRule } from "@/ehr/profile";
import { codeFamily, translateResource } from "@/ehr/translate";
import { SYSTEM } from "@/mapping/systems";
import {
  ecwCondition,
  ecwVital,
  epicCondition,
  oracleAllergy,
  veradigmMedication,
} from "@/ehr/fixtures";

const now = new Date("2026-12-13T00:00:00Z");

const createCap = (iss: string, types: { type: string; codes: string[] }[]) =>
  summarizeCapability(
    {
      resourceType: "CapabilityStatement",
      rest: [
        {
          mode: "server",
          resource: types.map((row) => ({
            type: row.type,
            interaction: row.codes.map((code) => ({ code })),
          })),
        },
      ],
    },
    iss,
  );

const item = (resource: Record<string, unknown>, over: Partial<WriteItem> = {}): WriteItem => ({
  id: "i1",
  ordinal: 0,
  category: "PROBLEM",
  match: "NEW",
  display: "line",
  current: null,
  incoming: { resourceType: String(resource.resourceType), resource },
  decision: { action: "ACCEPT", editedResource: null },
  ...over,
});

describe("vendor profiles", () => {
  it("matches sandbox hosts and leaves every other host generic", () => {
    expect(profileForIss("https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4").id).toBe(
      "epic",
    );
    expect(profileForIss("https://fhir-ehr-code.cerner.com/r4/tenant").id).toBe("oracle");
    expect(profileForIss("https://fhir4.eclinicalworks.com/fhir/r4/ABCD").id).toBe("ecw");
    expect(profileForIss("https://fhir4.healow.com/fhir/r4/JAFJCD").id).toBe("ecw");
    expect(profileForIss("https://staging-fhir.ecwcloud.com/fhir/r4/x").id).toBe("ecw");
    expect(
      profileForIss("https://tw181unityfhir.open.allscripts.com/R4/open-veradigmtwr4").id,
    ).toBe("veradigm");
    expect(profileForIss("https://fhir.fhirpoint.open.allscripts.com/fhirroute/fhir/Cust").id).toBe(
      "veradigm",
    );
    expect(
      profileForIss("https://scmfhirconnect.open.allscripts.com:4438/R4/fhir-VeradigmSCMR4").id,
    ).toBe("veradigm");
    expect(profileForIss("http://127.0.0.1:4010/fhir").id).toBe("generic");
    expect(sourceSystemFor("https://fhir4.healow.com/fhir/r4/JAFJCD")).toBe("ecw-sandbox");
    expect(sourceSystemFor("https://fhir.epic.com/api/FHIR/R4")).toBe("epic-sandbox");
    expect(sourceSystemFor("https://vendor.epic.com/api/FHIR/R4")).toBe("smart:vendor.epic.com");
    expect(serverLabel("https://fhir4.eclinicalworks.com/fhir/r4/ABCD")).toBe("eClinicalWorks");
    expect(serverLabel("https://example-ehr.test/fhir")).toBe("example-ehr.test");
  });

  it("records the published write rules", () => {
    expect(writeRule(EPIC, "Condition", "create").kind).toBe("capability");
    expect(writeRule(ORACLE, "AllergyIntolerance", "update").kind).toBe("capability");
    expect(writeRule(ECW, "Condition", "create").kind).toBe("contract");
    expect(writeRule(ECW, "Condition", "update").kind).toBe("unsupported");
    expect(writeRule(ECW, "AllergyIntolerance", "update").kind).toBe("unsupported");
    expect(writeRule(ECW, "MedicationRequest", "create").kind).toBe("contract");
    expect(writeRule(ECW, "MedicationRequest", "update").kind).toBe("unsupported");
    expect(writeRule(ECW, "Observation", "create").kind).toBe("contract");
    expect(writeRule(ECW, "Observation", "update").kind).toBe("unsupported");
    expect(writeRule(ECW, "Immunization", "update").kind).toBe("contract");
    expect(writeRule(ECW, "QuestionnaireResponse", "create").kind).toBe("capability");
    for (const type of ["Condition", "AllergyIntolerance", "MedicationRequest", "Observation"]) {
      expect(writeRule(VERADIGM, type, "create").kind).toBe("unsupported");
      expect(writeRule(VERADIGM, type, "update").kind).toBe("unsupported");
    }
    expect(VERADIGM.documentedAuth?.authorize).toContain("authorizationV2-veradigmtwr4");
    expect(VERADIGM.documentedAuth?.token).toContain("authorizationV2-veradigmtwr4");
  });
});

describe("write path", () => {
  const ecw = "https://fhir4.eclinicalworks.com/fhir/r4/ABCD";
  const veradigm = "https://tw181unityfhir.intranet.open.allscripts.com/R4/fhir-veradigmtwr4";

  it("keeps an Epic package on the CapabilityStatement and retarget", () => {
    const iss = "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4";
    const pkg = buildWritePackage({
      runId: "r",
      items: [item(epicCondition)],
      capability: createCap(iss, [{ type: "Condition", codes: ["create"] }]),
      fhirPatientId: "ehr-p",
      now,
      iss,
    });
    expect(pkg.vendor).toBe("epic");
    expect(pkg.candidates[0]).toMatchObject({
      path: "fhir",
      reason: "server declares create for Condition",
    });
    expect(pkg.bundle.entry[0]!.resource.subject).toEqual({ reference: "Patient/ehr-p" });
    expect(pkg.bundle.entry[0]!.resource).not.toHaveProperty("id");
    expect(JSON.stringify(pkg.bundle)).toContain("urn:medisync:fixture:epic-local");
  });

  it("holds an eCW problem in the export package until the server declares create or the contract flag is on", () => {
    const held = buildWritePackage({
      runId: "r",
      items: [item(ecwCondition)],
      capability: createCap(ecw, [{ type: "Condition", codes: ["read"] }]),
      fhirPatientId: "ehr-p",
      now,
      iss: ecw,
    });
    expect(held.bundle.entry).toEqual([]);
    expect(held.candidates[0]?.path).toBe("export-package");
    expect(held.candidates[0]?.reason).toMatch(/signed write contract/);
    expect(held.candidates[0]?.reason).toMatch(/export package/);

    const sent = buildWritePackage({
      runId: "r",
      items: [item(ecwCondition)],
      capability: createCap(ecw, [{ type: "Condition", codes: ["read"] }]),
      fhirPatientId: "ehr-p",
      now,
      iss: ecw,
      allowContractedWrites: true,
    });
    expect(sent.candidates[0]?.path).toBe("fhir");
    const code = sent.bundle.entry[0]!.resource.code as {
      coding: { system: string; code: string }[];
    };
    expect(code.coding.map((row) => row.system).sort()).toEqual(
      [SYSTEM.ICD10CM, SYSTEM.SNOMED].sort(),
    );
    expect(JSON.stringify(sent.bundle)).not.toContain("urn:medisync:fixture:ecw-practice");
    expect(sent.bundle.entry[0]!.resource.subject).toEqual({ reference: "Patient/ehr-p" });
  });

  it("names the missing eCW fields and refuses Condition update even when metadata allows it", () => {
    const incomplete = { ...ecwCondition, category: undefined };
    const missing = buildWritePackage({
      runId: "r",
      items: [item(incomplete)],
      capability: createCap(ecw, [{ type: "Condition", codes: ["create"] }]),
      fhirPatientId: "ehr-p",
      now,
      iss: ecw,
    });
    expect(missing.candidates[0]).toMatchObject({ path: "export-package" });
    expect(missing.candidates[0]?.reason).toMatch(/category/);
    expect(missing.bundle.entry).toEqual([]);

    const update = buildWritePackage({
      runId: "r",
      items: [
        item(ecwCondition, {
          match: "CHANGED",
          current: { resourceType: "Condition", fhirId: "on-chart" },
        }),
      ],
      capability: createCap(ecw, [{ type: "Condition", codes: ["create", "update"] }]),
      fhirPatientId: "ehr-p",
      now,
      iss: ecw,
      allowContractedWrites: true,
    });
    expect(update.candidates[0]?.path).toBe("export-package");
    expect(update.candidates[0]?.reason).toMatch(/does not publish an update API for Condition/);
    expect(update.bundle.entry).toEqual([]);
  });

  it("does not write to Veradigm FHIR even when the CapabilityStatement says create", () => {
    const pkg = buildWritePackage({
      runId: "r",
      items: [item(veradigmMedication)],
      capability: createCap(veradigm, [{ type: "MedicationRequest", codes: ["create", "update"] }]),
      fhirPatientId: "ehr-p",
      now,
      iss: veradigm,
      allowContractedWrites: true,
    });
    expect(pkg.vendor).toBe("veradigm");
    expect(pkg.bundle.entry).toEqual([]);
    expect(pkg.candidates[0]?.reason).toMatch(/read-only/);
    expect(pkg.candidates[0]?.reason).toMatch(/export package/);
  });
});

describe("translation", () => {
  it("classifies SNOMED, ICD-10, RxNorm, and LOINC, including OID and ICD-10 aliases", () => {
    expect(codeFamily("urn:oid:2.16.840.1.113883.6.96")).toBe("snomed");
    expect(codeFamily("http://hl7.org/fhir/sid/icd-10")).toBe("icd10");
    expect(codeFamily(SYSTEM.RXNORM)).toBe("rxnorm");
    expect(codeFamily(SYSTEM.LOINC)).toBe("loinc");
    expect(codeFamily("urn:oid:2.16.840.1.113883.3.26.1.5")).toBe("other");
  });

  it("translates an Epic condition onto eCW: patient retarget, extensions gone, local code dropped", () => {
    const out = translateResource(epicCondition, [SYSTEM.SNOMED, SYSTEM.ICD10CM], "Patient/ecw-1");
    expect(out.strippedExtensions).toEqual([
      "http://hl7.org/fhir/StructureDefinition/condition-assertedDate",
    ]);
    expect(out.resource.subject).toEqual({ reference: "Patient/ecw-1" });
    expect(out.resource).not.toHaveProperty("id");
    expect(out.resource).not.toHaveProperty("meta");
    expect(out.resource).not.toHaveProperty("extension");
    const coding = (out.resource.code as { coding: { system: string; code: string }[] }).coding;
    expect(coding).toEqual([
      { system: SYSTEM.SNOMED, code: "59621000", display: "Essential hypertension" },
      { system: SYSTEM.ICD10CM, code: "I10", display: "Essential (primary) hypertension" },
    ]);
    expect(out.codes.some((code) => code.system === "other" && code.code === "HTN-LOCAL")).toBe(
      true,
    );
  });

  it("drops NDF-RT when an Oracle allergy is translated onto SNOMED and keeps the patient display", () => {
    const out = translateResource(oracleAllergy, [SYSTEM.SNOMED], "Patient/epic-1");
    const coding = (out.resource.code as { coding: { system: string }[]; text: string }).coding;
    expect(coding).toEqual([{ system: SYSTEM.SNOMED, code: "764146007", display: "Penicillin" }]);
    expect(out.resource.patient).toEqual({ reference: "Patient/epic-1", display: "Nancy SMART" });
    expect(JSON.stringify(out.resource)).not.toContain("2.16.840.1.113883.3.26.1.5");
    expect(out.codes.map((code) => code.system)).toContain("other");
  });

  it("keeps RxNorm on a Veradigm medication and LOINC on an eCW vital, and drops the other systems", () => {
    const med = translateResource(veradigmMedication, [SYSTEM.RXNORM], "Patient/ehr-p");
    const medCoding = (med.resource.medicationCodeableConcept as { coding: { system: string }[] })
      .coding;
    expect(medCoding).toEqual([
      { system: SYSTEM.RXNORM, code: "314076", display: "lisinopril 10 MG Oral Tablet" },
    ]);
    expect(med.resource.status).toBe("active");
    expect(med.resource.intent).toBe("order");

    const vital = translateResource(ecwVital, [SYSTEM.LOINC], "Patient/ehr-p");
    const vitalCoding = vital.resource.code as {
      coding: { system: string; code: string }[];
      text: string;
    };
    expect(vitalCoding.coding).toEqual([
      { system: SYSTEM.LOINC, code: "8480-6", display: "Systolic blood pressure" },
    ]);
    expect(vitalCoding.text).toBe("Blood pressure systolic");
    expect(vital.resource.valueQuantity).toEqual({
      value: 128,
      unit: "mmHg",
      system: "http://unitsofmeasure.org",
      code: "mm[Hg]",
    });
  });
});
