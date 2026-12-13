// Synthetic fixtures shaped like published vendor resources. They are not sandbox downloads and contain no PHI.
// Codes are the public sample codes vendors use in US Core examples (penicillin, hypertension, lisinopril, blood pressure).
import type { Json } from "@/ehr/shape";

/** Epic-style Condition: absolute patient reference, meta, a US Core extension, SNOMED plus ICD-10, and a local code. */
export const epicCondition: Json = {
  resourceType: "Condition",
  id: "eAbC.fixture",
  meta: { versionId: "3", source: "https://fhir.epic.com" },
  extension: [
    {
      url: "http://hl7.org/fhir/StructureDefinition/condition-assertedDate",
      valueDateTime: "2018-04-02",
    },
  ],
  clinicalStatus: {
    coding: [
      { system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" },
    ],
  },
  verificationStatus: {
    coding: [
      { system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" },
    ],
  },
  category: [
    {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/condition-category",
          code: "problem-list-item",
        },
      ],
    },
  ],
  code: {
    text: "Essential hypertension",
    coding: [
      { system: "http://snomed.info/sct", code: "59621000", display: "Essential hypertension" },
      {
        system: "http://hl7.org/fhir/sid/icd-10",
        code: "I10",
        display: "Essential (primary) hypertension",
      },
      { system: "urn:medisync:fixture:epic-local", code: "HTN-LOCAL", display: "HTN (local)" },
    ],
  },
  subject: {
    reference:
      "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4/Patient/erXuFYUfucBZaryVksYEcMg3",
  },
};

/** Oracle-style AllergyIntolerance read: SNOMED plus NDF-RT, a note with an author, and an absolute patient reference. */
export const oracleAllergy: Json = {
  resourceType: "AllergyIntolerance",
  id: "12780529",
  meta: { versionId: "14960467" },
  clinicalStatus: {
    coding: [
      {
        system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical",
        code: "active",
      },
    ],
  },
  verificationStatus: {
    coding: [
      {
        system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification",
        code: "confirmed",
      },
    ],
  },
  code: {
    text: "Penicillin",
    coding: [
      { system: "http://snomed.info/sct", code: "764146007", display: "Penicillin" },
      {
        system: "urn:oid:2.16.840.1.113883.3.26.1.5",
        code: "N0000005840",
        display: "Penicillin (NDF-RT)",
      },
    ],
  },
  patient: {
    reference: "https://fhir-ehr-code.cerner.com/r4/tenant/Patient/12724066",
    display: "Nancy SMART",
  },
  note: [
    {
      id: "14960469",
      authorReference: { reference: "Practitioner/1" },
      text: " Added via CheckinAsyst",
    },
  ],
};

/** eCW-style problem, including a fixture-only extension so tests can see it stripped. US Core category and both code systems. */
export const ecwCondition: Json = {
  resourceType: "Condition",
  id: "ecw-problem-fixture",
  extension: [{ url: "urn:medisync:fixture:ecw-practice", valueString: "fixture" }],
  clinicalStatus: {
    coding: [
      { system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" },
    ],
  },
  verificationStatus: {
    coding: [
      { system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" },
    ],
  },
  category: [
    {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/condition-category",
          code: "problem-list-item",
        },
      ],
    },
  ],
  code: {
    text: "Essential hypertension",
    coding: [
      {
        system: "urn:oid:2.16.840.1.113883.6.96",
        code: "59621000",
        display: "Essential hypertension",
      },
      {
        system: "http://hl7.org/fhir/sid/icd-10-cm",
        code: "I10",
        display: "Essential (primary) hypertension",
      },
    ],
  },
  subject: { reference: "Patient/practice-patient" },
};

/** Veradigm MedicationRequest using the elements their R4 reference lists (status, intent, medication, subject), plus an NDC. */
export const veradigmMedication: Json = {
  resourceType: "MedicationRequest",
  id: "tw-med-fixture",
  status: "active",
  intent: "order",
  medicationCodeableConcept: {
    text: "Lisinopril 10 MG Oral Tablet",
    coding: [
      {
        system: "http://www.nlm.nih.gov/research/umls/rxnorm",
        code: "314076",
        display: "lisinopril 10 MG Oral Tablet",
      },
      {
        system: "http://hl7.org/fhir/sid/ndc",
        code: "68180-513-01",
        display: "lisinopril 10 MG (NDC)",
      },
    ],
  },
  subject: { reference: "Patient/19" },
  authoredOn: "2024-03-01",
};

/** Vital sign shaped like an eCW Observation write: LOINC, vital-signs category, and a local code. */
export const ecwVital: Json = {
  resourceType: "Observation",
  id: "ecw-vital-fixture",
  status: "final",
  category: [
    {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/observation-category",
          code: "vital-signs",
        },
      ],
    },
  ],
  code: {
    text: "Blood pressure systolic",
    coding: [
      { system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" },
      { system: "urn:medisync:fixture:ecw-local", code: "SBP", display: "SBP" },
    ],
  },
  subject: { reference: "Patient/practice-patient" },
  effectiveDateTime: "2024-03-01T15:04:00Z",
  valueQuantity: { value: 128, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
};
