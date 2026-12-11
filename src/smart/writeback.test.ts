import { describe, expect, it } from "vitest";
import { summarizeCapability } from "@/smart/capability";
import { buildWritePackage, mergeForUpdate, retarget, type WriteItem } from "@/smart/writeback";

const capability = summarizeCapability(
  {
    resourceType: "CapabilityStatement",
    rest: [
      {
        mode: "server",
        resource: [
          { type: "AllergyIntolerance", interaction: [{ code: "read" }, { code: "create" }] },
          { type: "Condition", interaction: [{ code: "read" }, { code: "update" }] },
          { type: "MedicationStatement", interaction: [{ code: "read" }] },
        ],
      },
    ],
  },
  "https://ehr.example.test/fhir",
);

const allergy = {
  resourceType: "AllergyIntolerance",
  id: "outside-a1",
  meta: { source: "urn:medisync:source:synthea#x" },
  patient: { reference: "Patient/outside-p" },
  encounter: { reference: "Encounter/outside-e" },
  recorder: { reference: "Practitioner/outside-dr", display: "Dr. Outside" },
  code: { text: "Peanut" },
};

const item = (over: Partial<WriteItem>): WriteItem => ({
  id: "i1",
  ordinal: 0,
  category: "ALLERGY",
  match: "NEW",
  display: "Peanut",
  current: null,
  incoming: { resourceType: "AllergyIntolerance", resource: allergy },
  decision: { action: "ACCEPT", editedResource: null },
  ...over,
});

describe("buildWritePackage (dry run)", () => {
  const now = new Date("2026-10-12T00:00:00Z");

  it("creates accepted NEW lines the server allows, for the launched patient, outside references reduced to display", () => {
    const pkg = buildWritePackage({
      runId: "r",
      items: [item({})],
      capability,
      fhirPatientId: "ehr-p",
      now,
    });
    expect(pkg).toMatchObject({ dryRun: true, capabilityFrom: "https://ehr.example.test/fhir" });
    expect(pkg.candidates).toEqual([
      expect.objectContaining({
        interaction: "create",
        resourceType: "AllergyIntolerance",
        path: "fhir",
      }),
    ]);
    expect(pkg.bundle.entry).toEqual([
      {
        request: { method: "POST", url: "AllergyIntolerance" },
        resource: {
          resourceType: "AllergyIntolerance",
          patient: { reference: "Patient/ehr-p" },
          encounter: { display: "Encounter record not included" },
          recorder: { display: "Dr. Outside" },
          code: { text: "Peanut" },
        },
      },
    ]);
  });

  it("updates a CHANGED line in place, routes undeclared interactions to the export package, skips rejects and confirmations", () => {
    const condition = {
      resourceType: "Condition",
      id: "outside-c",
      subject: { reference: "Patient/outside-p" },
      code: { text: "Asthma" },
    };
    const pkg = buildWritePackage({
      runId: "r",
      items: [
        item({
          id: "u",
          current: { resourceType: "Condition", fhirId: "ehr-c" },
          incoming: { resourceType: "Condition", resource: condition },
        }),
        item({ id: "rej", decision: { action: "REJECT", editedResource: null } }),
        item({
          id: "same",
          match: "SAME",
          current: { resourceType: "AllergyIntolerance", fhirId: "ehr-a" },
        }),
        item({ id: "none", decision: null }),
        item({
          id: "confirm",
          current: { resourceType: "AllergyIntolerance", fhirId: "ehr-a" },
          incoming: null,
        }),
        item({
          id: "med",
          incoming: {
            resourceType: "MedicationStatement",
            resource: { resourceType: "MedicationStatement", id: "m" },
          },
        }),
        item({
          id: "type",
          current: { resourceType: "MedicationRequest", fhirId: "ehr-m" },
          incoming: {
            resourceType: "MedicationStatement",
            resource: { resourceType: "MedicationStatement", id: "m" },
          },
        }),
      ],
      capability,
      fhirPatientId: "ehr-p",
      now,
    });
    expect(pkg.candidates.map((c) => [c.itemId, c.interaction, c.path])).toEqual([
      ["u", "update", "fhir"],
      ["med", "create", "export-package"],
      ["type", "update", "export-package"],
    ]);
    expect(pkg.bundle.entry).toEqual([
      {
        request: { method: "PUT", url: "Condition/ehr-c" },
        resource: {
          resourceType: "Condition",
          id: "ehr-c",
          subject: { reference: "Patient/ehr-p" },
          code: { text: "Asthma" },
        },
      },
    ]);
  });

  it("uses the edited copy for EDIT, and sends nothing via FHIR without a CapabilityStatement", () => {
    const edited = { ...allergy, code: { text: "Peanut (edited)" } };
    const pkg = buildWritePackage({
      runId: "r",
      items: [item({ decision: { action: "EDIT", editedResource: edited } })],
      capability: null,
      fhirPatientId: "ehr-p",
      now,
    });
    expect(pkg.candidates[0]).toMatchObject({
      decision: "EDIT",
      path: "export-package",
      reason: "server CapabilityStatement not available",
    });
    expect(pkg.bundle.entry).toEqual([]);
    expect(retarget(edited, "Patient/ehr-p").code).toEqual({ text: "Peanut (edited)" });
  });

  it("rewrites absolute Epic and Oracle patient references and drops the other EHR's ids", () => {
    const epic = {
      resourceType: "Condition",
      id: "eAbC.123",
      meta: { versionId: "3", source: "https://fhir.epic.com" },
      subject: {
        reference:
          "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4/Patient/erXuFYUfucBZaryVksYEcMg3",
      },
      encounter: {
        reference: "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4/Encounter/enc9/_history/1",
      },
      code: { text: "Hypertension" },
    };
    const oracle = {
      resourceType: "AllergyIntolerance",
      id: "12742069",
      meta: { lastUpdated: "2024-01-01T00:00:00Z" },
      patient: {
        reference: "https://fhir-ehr-code.cerner.com/r4/tenant/Patient/12724066",
        display: "Nancy SMART",
      },
      recorder: { reference: "Practitioner/12742069", display: "Dr. Cerner" },
      note: [{ text: "see #local" }],
      reaction: [{ substance: { reference: "#peanut" } }],
      code: { text: "Peanut" },
    };
    const condition = retarget(epic, "Patient/12724066");
    const allergyOut = retarget(oracle, "Patient/erXuFYUfucBZaryVksYEcMg3");
    expect(condition).toEqual({
      resourceType: "Condition",
      subject: { reference: "Patient/12724066" },
      encounter: { display: "Encounter record not included" },
      code: { text: "Hypertension" },
    });
    expect(allergyOut).toMatchObject({
      resourceType: "AllergyIntolerance",
      patient: { reference: "Patient/erXuFYUfucBZaryVksYEcMg3", display: "Nancy SMART" },
      recorder: { display: "Dr. Cerner" },
      reaction: [{ substance: { reference: "#peanut" } }],
    });
    expect(JSON.stringify(condition)).not.toMatch(/erXu|enc9|eAbC|versionId/);
    expect(JSON.stringify(allergyOut)).not.toMatch(/12724066|12742069|lastUpdated/);

    const pkg = buildWritePackage({
      runId: "r",
      items: [
        item({ incoming: { resourceType: "Condition", resource: epic } }),
        item({
          id: "oracle",
          incoming: { resourceType: "AllergyIntolerance", resource: oracle },
        }),
      ],
      capability: summarizeCapability(
        {
          resourceType: "CapabilityStatement",
          rest: [
            {
              mode: "server",
              resource: [
                { type: "Condition", interaction: [{ code: "create" }] },
                { type: "AllergyIntolerance", interaction: [{ code: "create" }] },
              ],
            },
          ],
        },
        "https://fhir-ehr-code.cerner.com/r4/tenant",
      ),
      fhirPatientId: "12724066",
      now,
    });
    expect(pkg.bundle.entry.map((e) => e.request)).toEqual([
      { method: "POST", url: "Condition" },
      { method: "POST", url: "AllergyIntolerance" },
    ]);
    expect(pkg.bundle.entry.every((e) => !("id" in e.resource) && !("meta" in e.resource))).toBe(true);
    expect(pkg.bundle.entry[0]!.resource.subject).toEqual({ reference: "Patient/12724066" });
    expect(pkg.bundle.entry[1]!.resource.patient).toEqual({
      reference: "Patient/12724066",
      display: "Nancy SMART",
    });
    const body = JSON.stringify(pkg.bundle);
    expect(body).not.toMatch(/erXu|enc9|eAbC|12742069|versionId/);
    expect(body).toContain("Patient/12724066");
  });

  it("moves a non-numeric SNOMED code to text and keeps an existing note on update", () => {
    const allergy = retarget(
      {
        resourceType: "AllergyIntolerance",
        id: "src",
        patient: { reference: "Patient/epic" },
        reaction: [
          {
            manifestation: [
              { coding: [{ system: "http://snomed.info/sct", code: "Anaphylaxis" }], text: "" },
            ],
          },
        ],
      },
      "Patient/12724066",
    );
    expect(allergy.reaction).toEqual([{ manifestation: [{ text: "Anaphylaxis" }] }]);
    expect(JSON.stringify(allergy)).not.toContain('"code":"Anaphylaxis"');

    const merged = mergeForUpdate(
      {
        resourceType: "AllergyIntolerance",
        id: "12780529",
        meta: { versionId: "4" },
        note: [{ text: "confirmed in chart" }],
        encounter: { reference: "Encounter/on-target" },
        code: { text: "Old" },
      },
      allergy,
    );
    expect(merged.note).toEqual([{ text: "confirmed in chart" }]);
    expect(merged.encounter).toEqual({ reference: "Encounter/on-target" });
    expect(merged.meta).toBeUndefined();
    expect(merged.patient).toEqual({ reference: "Patient/12724066" });
  });
});
