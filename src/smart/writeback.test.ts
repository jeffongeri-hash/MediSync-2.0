import { describe, expect, it } from "vitest";
import { summarizeCapability } from "@/smart/capability";
import {
  buildWritePackage,
  ifMatchHeader,
  mergeForUpdate,
  oracleAllergyUpdate,
  retarget,
  type WriteItem,
} from "@/smart/writeback";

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

  it("shapes an Oracle allergy update from the live chart and the accepted Epic line", () => {
    const current = {
      resourceType: "AllergyIntolerance",
      id: "12780529",
      meta: { versionId: "14960467", lastUpdated: "2025-07-17T11:05:12Z" },
      text: { status: "generated", div: "<div xmlns=\"http://www.w3.org/1999/xhtml\">Penicillin</div>" },
      clinicalStatus: {
        coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical", code: "active", display: "Active" }],
        text: "Active",
      },
      verificationStatus: {
        coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: "confirmed", display: "Confirmed" }],
        text: "Active",
      },
      criticality: "unable-to-assess",
      code: {
        coding: [{ system: "http://snomed.info/sct", code: "764146007", display: "Penicillin" }],
        text: "Penicillin",
      },
      patient: { reference: "Patient/12724066", display: "PATCHTEST2, NANCY" },
      onsetDateTime: "1900-01-01T00:00:00Z",
      recordedDate: "2021-10-05T20:30:37Z",
      recorder: { reference: "Practitioner/1", display: "SYSTEM, SYSTEM Cerner" },
      note: [
        {
          id: "14960469",
          authorReference: { reference: "Practitioner/1", display: "SYSTEM, SYSTEM Cerner" },
          time: "2025-07-17T11:05:12Z",
          text: " Added via CheckinAsyst",
        },
      ],
    };
    const ndf = Array.from({ length: 42 }, (_, i) => ({
      code: `N${String(i).padStart(10, "0")}`,
      system: "urn:oid:2.16.840.1.113883.3.26.1.5",
    }));
    const incoming = {
      resourceType: "AllergyIntolerance",
      id: "12780529",
      code: {
        text: "PENICILLINS",
        coding: [{ code: "764146007", system: "http://snomed.info/sct", display: "PENICILLINS" }, ...ndf],
      },
      type: "allergy",
      patient: { display: "Cadence, Anna", reference: "Patient/12724066" },
      category: ["medication", "food", "biologic"],
      reaction: [
        {
          description: "Anaphylaxis",
          manifestation: [{ text: "Anaphylaxis", coding: [{ code: "Anaphylaxis", system: "http://snomed.info/sct" }] }],
        },
      ],
      recorder: { type: "Practitioner", display: "Provider Maks Revelle" },
      criticality: "high",
      recordedDate: "2026-10-16T20:10:34Z",
      onsetDateTime: "2026-10-16",
      clinicalStatus: {
        text: "Active",
        coding: [{ code: "active", system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical", display: "Active", version: "4.0.0" }],
      },
      verificationStatus: {
        text: "Confirmed",
        coding: [{ code: "refuted", system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification" }],
      },
    };
    const body = oracleAllergyUpdate(current, incoming);
    expect(body).toMatchObject({
      resourceType: "AllergyIntolerance",
      id: "12780529",
      patient: { reference: "Patient/12724066" },
      category: ["medication"],
      criticality: "high",
      type: "allergy",
      onsetDateTime: "2026-10-16T00:00:00Z",
      recordedDate: "2026-10-16T20:10:34Z",
      recorder: { reference: "Practitioner/1" },
      note: [{ id: "14960469", text: " Added via CheckinAsyst" }],
      clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical", code: "active" }] },
      verificationStatus: {
        coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: "confirmed" }],
      },
    });
    expect(body.code).toEqual({
      coding: [{ system: "http://snomed.info/sct", code: "764146007", display: "PENICILLINS" }],
      text: "PENICILLINS",
    });
    expect(body).not.toHaveProperty("reaction");
    expect(body).not.toHaveProperty("text");
    expect(body).not.toHaveProperty("meta");
    expect(JSON.stringify(body)).not.toContain("authorReference");
    expect(JSON.stringify(body)).not.toContain("2.16.840.1.113883.3.26.1.5");
    expect(JSON.stringify(body)).not.toContain("Anaphylaxis");
    expect(JSON.stringify(body)).not.toContain("Cadence");
  });

  it("drops a blank condition note author and sends an Epic medication as a documented codeable concept", () => {
    const condition = retarget(
      {
        resourceType: "Condition",
        id: "c-fever",
        subject: { reference: "Patient/epic" },
        code: { text: "Fever with chills" },
        note: [
          {
            text: "Started overnight",
            authorReference: { reference: "Practitioner/e1", display: "Dr Epic" },
          },
        ],
      },
      "Patient/12724066",
    );
    expect(condition).not.toHaveProperty("note");
    expect(JSON.stringify(condition)).not.toContain("authorReference");

    const med = retarget(
      {
        resourceType: "MedicationRequest",
        id: "mr-hold",
        status: "on-hold",
        intent: "order",
        subject: { reference: "Patient/epic" },
        medicationReference: { reference: "Medication/eMed", display: "albuterol 2.5 mg/3 mL nebulizer" },
        reportedReference: { display: "Cadence, Anna" },
        dosageInstruction: [{ text: "nebulized", doseAndRate: [{ doseQuantity: { value: 2.5, unit: "mg" } }] }],
      },
      "Patient/12724066",
    );
    expect(med.medicationCodeableConcept).toEqual({ text: "albuterol 2.5 mg/3 mL nebulizer" });
    expect(med).not.toHaveProperty("medicationReference");
    expect(med).not.toHaveProperty("reportedReference");
    expect(med.reportedBoolean).toBe(true);
    expect(med.status).toBe("active");
    expect(med.doNotPerform).toBe(false);
    expect(med.subject).toEqual({ reference: "Patient/12724066" });
    expect(med).not.toHaveProperty("encounter");
    expect(med).not.toHaveProperty("requester");
    expect(med).not.toHaveProperty("id");
    expect(med.dosageInstruction).toEqual([
      {
        text: "nebulized",
        doseAndRate: [
          { doseQuantity: { value: 2.5, unit: "mg", system: "http://unitsofmeasure.org", code: "mg" } },
        ],
      },
    ]);
  });

  it("matches the Condition body Oracle accepted, and binds a medication to the launch encounter", () => {
    const created = retarget(
      {
        resourceType: "Condition",
        subject: { reference: "Patient/epic-anna", display: "Cadence, Anna" },
        category: [
          {
            text: "Problem List Item",
            coding: [
              {
                code: "problem-list-item",
                system: "http://terminology.hl7.org/CodeSystem/condition-category",
                display: "Problem List Item",
              },
            ],
          },
        ],
        recorder: { display: "Provider Maks Revelle" },
        recordedDate: "2026-10-16",
        onsetDateTime: "2026-10-16",
        code: {
          text: "Lumbar and sacral arthritis",
          coding: [{ system: "http://snomed.info/sct", code: "61203005", display: "LUMBAR AND/OR SACRAL ARTHRITIS" }],
        },
        clinicalStatus: {
          text: "Active",
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active", display: "Active" }],
        },
        verificationStatus: {
          text: "Confirmed",
          coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }],
        },
        note: [
          {
            text: "From the outside chart",
            authorReference: { reference: "Practitioner/epic-author", display: "Dr Epic" },
          },
        ],
      },
      "Patient/12724066",
    );
    expect(created).not.toHaveProperty("note");
    expect(created.recorder).toEqual({ display: "Provider Maks Revelle" });
    expect(created.subject).toEqual({ reference: "Patient/12724066", display: "Cadence, Anna" });
    expect(created.onsetDateTime).toBe("2026-10-16");

    const med = retarget(
      {
        resourceType: "MedicationRequest",
        status: "on-hold",
        intent: "order",
        subject: { reference: "Patient/epic" },
        medicationReference: {
          reference: "Medication/flu",
          display: "influenza virus trivalent vaccine (FLUZONE) injection 0.5 mL",
        },
        encounter: { reference: "Encounter/epic-visit", display: "Office visit" },
        requester: { reference: "Practitioner/epic-doc", display: "Dr Epic" },
        dosageInstruction: [{ doseAndRate: [{ doseQuantity: { value: 0.5, unit: "mL" } }] }],
      },
      "Patient/12724066",
      undefined,
      {
        encounter: "97953477",
        practitioner: "https://fhir-ehr-code.cerner.com/r4/tenant/Practitioner/12742069",
      },
    );
    expect(med.encounter).toEqual({ reference: "Encounter/97953477" });
    expect(med).not.toHaveProperty("requester");
    expect(med.medicationCodeableConcept).toEqual({
      text: "influenza virus trivalent vaccine (FLUZONE) injection 0.5 mL",
    });
    expect(med.reportedBoolean).toBe(true);
    expect(med.intent).toBe("order");
    expect(med.status).toBe("active");
    expect(med.dosageInstruction).toEqual([
      {
        doseAndRate: [
          { doseQuantity: { value: 0.5, unit: "mL", system: "http://unitsofmeasure.org", code: "mL" } },
        ],
      },
    ]);
  });

  it("shapes the Epic FLUZONE and albuterol lines to the Oracle create example", () => {
    const flu = retarget(
      {
        resourceType: "MedicationRequest",
        status: "on-hold",
        intent: "order",
        category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/medicationrequest-category", code: "outpatient" }] }],
        medicationReference: {
          reference: "Medication/flu",
          display: "influenza virus trivalent vaccine (FLUZONE) injection 0.5 mL",
        },
        subject: { reference: "Patient/epic-henry", display: "Henry" },
        encounter: { reference: "Encounter/epic-visit", display: "Office visit" },
        authoredOn: "2026-10-16T15:00:00Z",
        requester: { reference: "Practitioner/epic-doc", display: "Dr Epic" },
        courseOfTherapyType: { text: "acute" },
        dosageInstruction: [
          {
            text: "0.5 mL, Intramuscular, Once",
            timing: { code: { text: "Once" }, repeat: { count: 1, frequency: 1, period: 1, periodUnit: "d" } },
            route: {
              text: "Intramuscular",
              coding: [{ system: "http://snomed.info/sct", code: "78421000", display: "Intramuscular route" }],
            },
            doseAndRate: [],
          },
        ],
        dispenseRequest: {
          numberOfRepeatsAllowed: 0,
          quantity: { value: 0.5, unit: "mL" },
          expectedSupplyDuration: { value: 1, unit: "day", system: "http://unitsofmeasure.org", code: "d" },
        },
      },
      "Patient/12724066",
      undefined,
      { encounter: "97953477", practitioner: "Practitioner/12742069" },
    );
    expect(flu).toEqual({
      resourceType: "MedicationRequest",
      status: "active",
      intent: "order",
      doNotPerform: false,
      reportedBoolean: true,
      medicationCodeableConcept: { text: "influenza virus trivalent vaccine (FLUZONE) injection 0.5 mL" },
      subject: { reference: "Patient/12724066" },
      encounter: { reference: "Encounter/97953477" },
      dosageInstruction: [
        {
          text: "0.5 mL, Intramuscular, Once",
          timing: { repeat: { count: 1 } },
          route: { coding: [{ system: "http://snomed.info/sct", code: "78421000" }] },
        },
      ],
      dispenseRequest: {
        numberOfRepeatsAllowed: 0,
        quantity: { value: 0.5, system: "http://unitsofmeasure.org", code: "mL" },
      },
    });

    const albuterol = retarget(
      {
        resourceType: "MedicationRequest",
        status: "active",
        intent: "order",
        subject: { reference: "Patient/epic-kyle", display: "Kyle" },
        medicationCodeableConcept: {
          text: "albuterol (PROVENTIL) 2.5 MG/3ML 0.083% nebulizer solution",
          coding: [
            {
              system: "http://www.nlm.nih.gov/research/umls/rxnorm",
              code: "630208",
              display: "albuterol 0.83 MG/ML Inhalation Solution",
            },
            { system: "urn:oid:2.16.840.1.113883.6.88", code: "630208" },
            { system: "http://hl7.org/fhir/sid/ndc", code: "0085-1132-01" },
          ],
        },
        category: [{ text: "Community" }],
        authoredOn: "2026-10-16",
        requester: { reference: "Practitioner/epic-doc" },
        courseOfTherapyType: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/medicationrequest-course-of-therapy", code: "continuous" }] },
        extension: [{ url: "http://epic.test/ext", valueString: "x" }],
        dosageInstruction: [
          {
            text: "2.5 mg inhaled via nebulizer",
            additionalInstruction: [{ text: "via nebulizer", coding: [{ display: "via nebulizer" }] }],
            timing: {
              repeat: { frequency: 4, period: 1, periodUnit: "d" },
              code: {
                text: "Q6H",
                coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-GTSAbbreviation", code: "Q6H", display: "Q6H" }],
              },
            },
            asNeededBoolean: false,
            route: {
              text: "Respiratory tract",
              coding: [{ system: "http://snomed.info/sct", code: "447694001", display: "Respiratory tract route" }],
            },
            doseAndRate: [
              { type: { text: "ordered" }, doseQuantity: { value: 2.5, unit: "mg" } },
              { rateQuantity: { value: 3, unit: "mL" } },
            ],
          },
        ],
        dispenseRequest: { numberOfRepeatsAllowed: 3, quantity: { value: 75, unit: "mL" } },
      },
      "Patient/12724066",
      undefined,
      { encounter: "Encounter/97953477", practitioner: "Practitioner/12742069" },
    );
    expect(albuterol).toEqual({
      resourceType: "MedicationRequest",
      status: "active",
      intent: "order",
      doNotPerform: false,
      reportedBoolean: true,
      medicationCodeableConcept: {
        coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "630208" }],
        text: "albuterol (PROVENTIL) 2.5 MG/3ML 0.083% nebulizer solution",
      },
      subject: { reference: "Patient/12724066" },
      encounter: { reference: "Encounter/97953477" },
      dosageInstruction: [
        {
          text: "2.5 mg inhaled via nebulizer",
          additionalInstruction: [{ text: "via nebulizer" }],
          timing: {
            code: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-GTSAbbreviation", code: "Q6H" }] },
          },
          route: { coding: [{ system: "http://snomed.info/sct", code: "447694001" }] },
          doseAndRate: [
            { doseQuantity: { value: 2.5, unit: "mg", system: "http://unitsofmeasure.org", code: "mg" } },
          ],
        },
      ],
      dispenseRequest: {
        numberOfRepeatsAllowed: 3,
        quantity: { value: 75, system: "http://unitsofmeasure.org", code: "mL" },
      },
    });
    expect(albuterol).not.toHaveProperty("requester");
    expect(albuterol).not.toHaveProperty("category");
    expect(JSON.stringify(albuterol)).not.toContain("frequency");
    expect(JSON.stringify(albuterol)).not.toContain("ndc");
  });
});

describe("ifMatchHeader", () => {
  it("prefers meta.versionId over a hashed gateway ETag", () => {
    expect(ifMatchHeader('W/"265ab8bef9e98fff641b4836accc188d"', "14960467")).toBe('W/"14960467"');
    expect(ifMatchHeader('W/"9822763ed97a9c7b1f2c3a93b50f354c"', "15304611")).toBe('W/"15304611"');
    expect(ifMatchHeader('W/"265ab8bef9e98fff641b4836accc188d"', null)).toBe(
      'W/"265ab8bef9e98fff641b4836accc188d"',
    );
    expect(ifMatchHeader(null, null)).toBeNull();
  });
});
