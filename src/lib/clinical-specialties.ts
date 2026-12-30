import { abstentionAnswer } from "./clinical-abstention";
// Specialty Cross-EHR Instant Clinical Snapshots:
//   - Elderly Fall (Geriatrics / ED): Eleanor812 Holloway (81F)
//   - OB/GYN: Camila304 Reyes (29F)
//   - Pediatrics: Leo109 Park (7M)
// Synthetic data only — zero real PHI.

import {
  SNAPSHOT_COMPATIBILITY,
  type BloodThinnerEntry,
  type CompatibilityEntry,
  type FlagLevel,
  type SnapshotAnswer,
  type SnapshotEvidence,
  type SnapshotPatient,
  type SourceEhr,
} from "./clinical-snapshot";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type BeersMedicationEntry = {
  id: string;
  name: string;
  sig: string;
  beersCriteria: boolean;
  flagLabel: string;
  severity: "high" | "watch";
  rationale: string;
  evidence: SnapshotEvidence;
};

export type TherapyNoteEntry = {
  id: string;
  discipline: "PT" | "OT";
  title: string;
  date: string;
  relativeText: string;
  highlights: string[];
  evidence: SnapshotEvidence;
};

export type JointSurgeryEntry = {
  id: string;
  name: string;
  date: string;
  laterality: "Right" | "Left" | "Bilateral";
  jointTag: string;
  prosthetic: boolean;
  notes?: string;
  evidence: SnapshotEvidence;
};

export type ElderlyFallSnapshot = {
  complaint: "elderly-fall";
  complaintLabel: string;
  patient: SnapshotPatient;
  inrSummary: {
    value: string;
    target: string;
    date: string;
    loinc: string;
    evidence: SnapshotEvidence;
  };
  bloodThinners: BloodThinnerEntry[];
  bloodThinnerSafety: { level: "critical" | "warning" | "info"; text: string };
  medications: BeersMedicationEntry[];
  therapyNotes: TherapyNoteEntry[];
  surgeries: JointSurgeryEntry[];
  sources: { sourceEhr: SourceEhr; details: string[] }[];
  compatibility: CompatibilityEntry[];
  evidence: SnapshotEvidence[];
};

export type StiResultEntry = {
  name: string;
  result: string;
  status: "negative" | "positive";
};

export type ObgynSnapshot = {
  complaint: "obgyn";
  complaintLabel: string;
  patient: SnapshotPatient;
  bloodType: {
    aboRh: string;
    antibodyScreen: string;
    rhNegative: boolean;
    loinc: string;
    date: string;
    safetyBanner: string;
    evidence: SnapshotEvidence;
  };
  lmp: {
    date: string;
    relativeText: string;
    cycleNote: string;
    gestationalContext: string;
    loinc: string;
    evidence: SnapshotEvidence;
  };
  tvus: {
    date: string;
    relativeText: string;
    headline: string;
    headlineSub: string;
    findings: { text: string; highlight?: boolean }[];
    evidence: SnapshotEvidence;
  };
  papSmear: {
    date: string;
    cytology: string;
    cytologyDetail: string;
    hpvCoTest: string;
    nextDue: string;
    evidence: SnapshotEvidence;
  };
  stiPanel: {
    date: string;
    relativeText: string;
    results: StiResultEntry[];
    evidence: SnapshotEvidence;
  };
  hemoglobin: {
    title: string;
    loinc: string;
    valueDisplay: string;
    flag: FlagLevel;
    referenceText: string;
    hctDisplay: string;
    mcvDisplay: string;
    previousDisplay: string;
    intervalText: string;
    deltaText: string;
    trend: "falling" | "rising" | "stable";
    evidence: SnapshotEvidence;
    previousEvidence: SnapshotEvidence;
  };
  sources: { sourceEhr: SourceEhr; details: string[] }[];
  compatibility: CompatibilityEntry[];
  evidence: SnapshotEvidence[];
};

export type ImmunizationPill = {
  vaccine: string;
  series: string;
  status: "up-to-date" | "due";
};

export type PediatricXrayEntry = {
  id: string;
  title: string;
  date: string;
  relativeText: string;
  impression: string;
  followUp?: string;
  evidence: SnapshotEvidence;
};

export type PediatricsSnapshot = {
  complaint: "pediatrics";
  complaintLabel: string;
  patient: SnapshotPatient;
  vaccinations: {
    summary: string;
    registryLabel: string;
    pills: ImmunizationPill[];
    evidence: SnapshotEvidence;
  };
  xrays: PediatricXrayEntry[];
  weightAllergiesMeds: {
    weightKg: number;
    weightLb: number;
    weightDate: string;
    dosingHint: string;
    weightEvidence: SnapshotEvidence;
    allergy: {
      substance: string;
      reaction: string;
      severity: "high" | "moderate";
      warning: string;
      evidence: SnapshotEvidence;
    };
    activeMed: {
      name: string;
      sig: string;
      indication: string;
      evidence: SnapshotEvidence;
    };
  };
  sources: { sourceEhr: SourceEhr; details: string[] }[];
  compatibility: CompatibilityEntry[];
  evidence: SnapshotEvidence[];
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fhirEvidence(params: {
  id: string;
  citationLabel: string;
  sourceEhr: SourceEhr;
  sourceDetail: string;
  resourceType: string;
  fhirId: string;
  sourcePath: string;
  resource: Record<string, unknown>;
}): SnapshotEvidence {
  return {
    id: params.id,
    citationLabel: params.citationLabel,
    sourceEhr: params.sourceEhr,
    sourceDetail: params.sourceDetail,
    provenance: {
      kind: "fhir",
      sourceEhr: params.sourceEhr,
      resourceType: params.resourceType,
      fhirId: params.fhirId,
      sourcePath: params.sourcePath,
      snippet: JSON.stringify(params.resource, null, 2),
    },
  };
}

function ocrEvidence(params: {
  id: string;
  citationLabel: string;
  sourceDetail: string;
  filename: string;
  section: string;
  lineStart: number;
  lineEnd: number;
  pageLines: string[];
}): SnapshotEvidence {
  return {
    id: params.id,
    citationLabel: params.citationLabel,
    sourceEhr: "Scanned Fax OCR",
    sourceDetail: params.sourceDetail,
    provenance: {
      kind: "ocr",
      sourceEhr: "Scanned Fax OCR",
      filename: params.filename,
      page: 1,
      lineStart: params.lineStart,
      lineEnd: params.lineEnd,
      section: params.section,
      snippet: params.pageLines.slice(params.lineStart - 1, params.lineEnd).join("\n"),
      pageLines: params.pageLines,
    },
  };
}

function summarizeSources(evidence: SnapshotEvidence[]): { sourceEhr: SourceEhr; details: string[] }[] {
  const map = new Map<SourceEhr, Set<string>>();
  for (const e of evidence) {
    if (!map.has(e.sourceEhr)) map.set(e.sourceEhr, new Set());
    if (e.sourceDetail) map.get(e.sourceEhr)!.add(e.sourceDetail);
  }
  return Array.from(map.entries()).map(([sourceEhr, details]) => ({
    sourceEhr,
    details: Array.from(details),
  }));
}

const cite = (e: SnapshotEvidence | undefined) => (e ? [{ itemId: e.id, label: e.citationLabel }] : []);

function dedupeCites(cs: { itemId: string; label: string }[]) {
  const seen = new Set<string>();
  return cs.filter((c) => (seen.has(c.itemId) ? false : (seen.add(c.itemId), true)));
}

// ---------------------------------------------------------------------------
// 1. Elderly Fall (Geriatrics / ED) — Eleanor812 Holloway (81F)
// ---------------------------------------------------------------------------

const HOME_HEALTH_OT_FAX_LINES = [
  "LAKEVIEW HOME HEALTH OCCUPATIONAL THERAPY — PROGRESS NOTE",
  "Patient: Holloway, Eleanor812 (DOB 1945-04-12, 81F) | Date: 2026-11-28",
  "Referring Diagnosis: Gait instability, s/p Right THA (2021), Left TKA (2018)",
  "",
  "ADL & HOME SAFETY ASSESSMENT:",
  "- Independent with basic ADLs using raised toilet seat & bathroom grab bars.",
  "- Mild left-hand grip weakness; uses built-up utensils and jar opener.",
  "- Home safety: loose scatter rugs removed; bedroom-to-bath nightlights placed.",
  "- Caregiver instructed on fall precautions and hip-precaution transfers.",
];

export function buildSyntheticElderlyFallSnapshot(): ElderlyFallSnapshot {
  const evWarfarin = fhirEvidence({
    id: "snap-fall-warfarin",
    citationLabel: "Epic · Warfarin 4 mg daily",
    sourceEhr: "Epic",
    sourceDetail: "Anticoagulation Clinic",
    resourceType: "MedicationRequest",
    fhirId: "epic-medreq-warfarin-812",
    sourcePath: "MedicationRequest/epic-medreq-warfarin-812",
    resource: {
      resourceType: "MedicationRequest",
      id: "epic-medreq-warfarin-812",
      status: "active",
      intent: "order",
      medicationCodeableConcept: {
        coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "855318", display: "Warfarin Sodium 4 MG Oral Tablet" }],
        text: "Warfarin 4 mg PO daily",
      },
      dosageInstruction: [{ text: "4 mg PO once daily; target INR 2.0-3.0" }],
      reasonCode: [{ text: "Permanent atrial fibrillation" }],
      authoredOn: "2026-12-11",
    },
  });

  const evInr = fhirEvidence({
    id: "snap-fall-inr",
    citationLabel: "Cerner · INR 2.9",
    sourceEhr: "Oracle Health (Cerner)",
    sourceDetail: "ED Lab",
    resourceType: "Observation",
    fhirId: "cerner-inr-812",
    sourcePath: "Observation/cerner-inr-812",
    resource: {
      resourceType: "Observation",
      id: "cerner-inr-812",
      status: "final",
      code: {
        coding: [{ system: "http://loinc.org", code: "6301-6", display: "INR in Platelet poor plasma by Coagulation assay" }],
        text: "INR",
      },
      effectiveDateTime: "2026-12-20T08:10:00Z",
      valueQuantity: { value: 2.9, unit: "{INR}" },
      referenceRange: [{ text: "Therapeutic target 2.0–3.0 (AFib)" }],
    },
  });

  const evAspirin = fhirEvidence({
    id: "snap-fall-aspirin",
    citationLabel: "Cerner · Aspirin 81 mg",
    sourceEhr: "Oracle Health (Cerner)",
    sourceDetail: "Med Rec",
    resourceType: "MedicationRequest",
    fhirId: "cerner-medreq-asa-812",
    sourcePath: "MedicationRequest/cerner-medreq-asa-812",
    resource: {
      resourceType: "MedicationRequest",
      id: "cerner-medreq-asa-812",
      status: "active",
      intent: "order",
      medicationCodeableConcept: { text: "Aspirin 81 mg PO daily" },
      dosageInstruction: [{ text: "81 mg PO once daily" }],
      reasonCode: [{ text: "Coronary artery disease" }],
    },
  });

  const evZolpidem = fhirEvidence({
    id: "snap-fall-zolpidem",
    citationLabel: "Epic · Zolpidem 5 mg QHS",
    sourceEhr: "Epic",
    sourceDetail: "Primary Care",
    resourceType: "MedicationRequest",
    fhirId: "epic-medreq-zolpidem-812",
    sourcePath: "MedicationRequest/epic-medreq-zolpidem-812",
    resource: {
      resourceType: "MedicationRequest",
      id: "epic-medreq-zolpidem-812",
      status: "active",
      medicationCodeableConcept: { text: "Zolpidem tartrate 5 mg PO QHS" },
      dosageInstruction: [{ text: "5 mg PO at bedtime for insomnia" }],
      note: [{ text: "AGS Beers Criteria 2023: Nonbenzodiazepine hypnotic — high risk of delirium, falls, and fractures." }],
    },
  });

  const evLorazepam = fhirEvidence({
    id: "snap-fall-lorazepam",
    citationLabel: "eCW · Lorazepam 0.5 mg PRN",
    sourceEhr: "eClinicalWorks",
    sourceDetail: "Outpatient Geriatrics",
    resourceType: "MedicationRequest",
    fhirId: "ecw-medreq-lorazepam-812",
    sourcePath: "MedicationRequest/ecw-medreq-lorazepam-812",
    resource: {
      resourceType: "MedicationRequest",
      id: "ecw-medreq-lorazepam-812",
      status: "active",
      medicationCodeableConcept: { text: "Lorazepam 0.5 mg PO Q8H PRN anxiety" },
      note: [{ text: "AGS Beers Criteria 2023: Benzodiazepine — avoid in older adults (falls, cognitive impairment, delirium)." }],
    },
  });

  const evDiphen = fhirEvidence({
    id: "snap-fall-diphenhydramine",
    citationLabel: "eCW · Diphenhydramine 25 mg PRN",
    sourceEhr: "eClinicalWorks",
    sourceDetail: "Medication History",
    resourceType: "MedicationRequest",
    fhirId: "ecw-medreq-diphen-812",
    sourcePath: "MedicationRequest/ecw-medreq-diphen-812",
    resource: {
      resourceType: "MedicationRequest",
      id: "ecw-medreq-diphen-812",
      status: "active",
      medicationCodeableConcept: { text: "Diphenhydramine 25 mg PO PRN sleep/itching" },
      note: [{ text: "AGS Beers Criteria 2023: Strong anticholinergic — confusion, sedation, orthostasis, falls." }],
    },
  });

  const evLisinopril = fhirEvidence({
    id: "snap-fall-lisinopril",
    citationLabel: "Epic · Lisinopril 20 mg daily",
    sourceEhr: "Epic",
    sourceDetail: "Primary Care",
    resourceType: "MedicationRequest",
    fhirId: "epic-medreq-lisinopril-812",
    sourcePath: "MedicationRequest/epic-medreq-lisinopril-812",
    resource: {
      resourceType: "MedicationRequest",
      id: "epic-medreq-lisinopril-812",
      status: "active",
      medicationCodeableConcept: { text: "Lisinopril 20 mg PO daily" },
      reasonCode: [{ text: "Essential hypertension — check orthostatic vitals after fall" }],
    },
  });

  const evPt = fhirEvidence({
    id: "snap-fall-pt",
    citationLabel: "Cerner · PT Mobility Note",
    sourceEhr: "Oracle Health (Cerner)",
    sourceDetail: "Rehab Services",
    resourceType: "DocumentReference",
    fhirId: "cerner-doc-pt-812",
    sourcePath: "DocumentReference/cerner-doc-pt-812",
    resource: {
      resourceType: "DocumentReference",
      id: "cerner-doc-pt-812",
      status: "current",
      type: { coding: [{ system: "http://loinc.org", code: "11508-9", display: "Physical therapy Progress note" }] },
      date: "2026-12-02",
      description: "Ambulates with rolling walker (RW), moderate assist on stairs; Timed Up-and-Go 19s (fall risk >12s); home fall precautions reviewed.",
    },
  });

  const evOt = ocrEvidence({
    id: "snap-ocr-fall-ot",
    citationLabel: "Fax OCR · Home Health OT p.1 L6–8",
    sourceDetail: "Home Health OT",
    filename: "lakeview-home-health-ot-2026-11-28.pdf",
    section: "ADL & HOME SAFETY ASSESSMENT",
    lineStart: 6,
    lineEnd: 8,
    pageLines: HOME_HEALTH_OT_FAX_LINES,
  });

  const evRightHip = fhirEvidence({
    id: "snap-fall-right-tha",
    citationLabel: "Epic · Right Total Hip (2021)",
    sourceEhr: "Epic",
    sourceDetail: "Orthopedics",
    resourceType: "Procedure",
    fhirId: "epic-proc-right-tha-812",
    sourcePath: "Procedure/epic-proc-right-tha-812",
    resource: {
      resourceType: "Procedure",
      id: "epic-proc-right-tha-812",
      status: "completed",
      code: { text: "Right Total Hip Replacement (Right THA)" },
      bodySite: [{ text: "Right hip joint" }],
      performedDateTime: "2021-05-14",
      note: [{ text: "Posterior approach cemented right total hip arthroplasty; evaluate for periprosthetic fracture on fall imaging." }],
    },
  });

  const evLeftKnee = fhirEvidence({
    id: "snap-fall-left-tka",
    citationLabel: "eCW · Left Total Knee (2018)",
    sourceEhr: "eClinicalWorks",
    sourceDetail: "Surgical History",
    resourceType: "Procedure",
    fhirId: "ecw-proc-left-tka-812",
    sourcePath: "Procedure/ecw-proc-left-tka-812",
    resource: {
      resourceType: "Procedure",
      id: "ecw-proc-left-tka-812",
      status: "completed",
      code: { text: "Left Total Knee Replacement (Left TKA)" },
      bodySite: [{ text: "Left knee joint" }],
      performedDateTime: "2018-09-20",
      note: [{ text: "Uncomplicated left total knee arthroplasty." }],
    },
  });

  const evCataract = fhirEvidence({
    id: "snap-fall-cataract",
    citationLabel: "eCW · Bilateral Cataracts (2020)",
    sourceEhr: "eClinicalWorks",
    sourceDetail: "Ophthalmology",
    resourceType: "Procedure",
    fhirId: "ecw-proc-cataract-812",
    sourcePath: "Procedure/ecw-proc-cataract-812",
    resource: {
      resourceType: "Procedure",
      id: "ecw-proc-cataract-812",
      status: "completed",
      code: { text: "Bilateral Cataract Extraction with IOL" },
      bodySite: [{ text: "Bilateral eyes" }],
      performedDateTime: "2020-03-11",
    },
  });

  const evidence = [
    evWarfarin,
    evInr,
    evAspirin,
    evZolpidem,
    evLorazepam,
    evDiphen,
    evLisinopril,
    evPt,
    evOt,
    evRightHip,
    evLeftKnee,
    evCataract,
  ];

  return {
    complaint: "elderly-fall",
    complaintLabel: "Elderly Fall (Geriatrics / ED)",
    patient: {
      name: "Eleanor812 Holloway",
      age: 81,
      sex: "F",
      mrn: "EH-812-ED",
      presentation: "Ground-level fall at home, ED geriatrics workup",
      arrivedAt: "2026-12-20T08:05:00Z",
    },
    inrSummary: {
      value: "INR 2.9",
      target: "target 2.0–3.0",
      date: "2026-12-20",
      loinc: "6301-6",
      evidence: evInr,
    },
    bloodThinners: [
      {
        id: "bt-warfarin",
        name: "Warfarin",
        sig: "4 mg PO daily",
        drugClass: "VKA",
        classLabel: "VKA · INR 2.9",
        indication: "Permanent atrial fibrillation (target INR 2.0–3.0)",
        lastFilledText: "last filled 9 days ago",
        warning: "Active VKA (INR 2.9) — high intracranial hemorrhage & hip-fracture surgical bleeding risk; check CT head & reversal protocol.",
        evidence: evWarfarin,
      },
      {
        id: "bt-asa-812",
        name: "Aspirin",
        sig: "81 mg PO daily",
        drugClass: "aspirin",
        classLabel: "Antiplatelet",
        indication: "Coronary artery disease",
        evidence: evAspirin,
      },
    ],
    bloodThinnerSafety: {
      level: "critical",
      text: "High intracranial hemorrhage & hip-fracture surgical bleeding risk (Warfarin INR 2.9 + Aspirin 81 mg) — check CT head & reversal protocol (4-factor PCC / Vitamin K).",
    },
    medications: [
      {
        id: "med-zolpidem",
        name: "Zolpidem 5 mg PO QHS",
        sig: "At bedtime",
        beersCriteria: true,
        flagLabel: "Beers Criteria · High Fall Risk · Sedative-Hypnotic",
        severity: "high",
        rationale: "Nonbenzodiazepine hypnotic increases nocturnal falls, delirium, and hip fracture risk.",
        evidence: evZolpidem,
      },
      {
        id: "med-lorazepam",
        name: "Lorazepam 0.5 mg PO PRN",
        sig: "Q8H PRN anxiety",
        beersCriteria: true,
        flagLabel: "Beers Criteria · Benzodiazepine · Delirium/Fall Risk",
        severity: "high",
        rationale: "Benzodiazepines are strongly discouraged by AGS Beers Criteria in older adults.",
        evidence: evLorazepam,
      },
      {
        id: "med-diphenhydramine",
        name: "Diphenhydramine 25 mg PO PRN",
        sig: "PRN sleep / itching",
        beersCriteria: true,
        flagLabel: "Beers Criteria · Strong Anticholinergic",
        severity: "high",
        rationale: "High anticholinergic burden causes sedation, confusion, and postural instability.",
        evidence: evDiphen,
      },
      {
        id: "med-lisinopril",
        name: "Lisinopril 20 mg PO daily",
        sig: "Once daily",
        beersCriteria: false,
        flagLabel: "Orthostatic Hypotension Watch",
        severity: "watch",
        rationale: "Check orthostatic blood pressures after ground-level fall.",
        evidence: evLisinopril,
      },
    ],
    therapyNotes: [
      {
        id: "note-pt",
        discipline: "PT",
        title: "Physical Therapy (PT)",
        date: "2026-12-02",
        relativeText: "18 days ago",
        highlights: [
          "Ambulates with rolling walker (RW); moderate assist on stairs",
          "Timed Up-and-Go (TUG): 19 sec (elevated fall risk > 12s)",
          "Home fall precautions & lower-extremity balance program",
        ],
        evidence: evPt,
      },
      {
        id: "note-ot",
        discipline: "OT",
        title: "Occupational Therapy (OT)",
        date: "2026-11-28",
        relativeText: "3 weeks ago",
        highlights: [
          "Independent with ADLs using raised toilet seat & bathroom grab bars",
          "Mild left-hand grip weakness (uses built-up utensils)",
          "Home safety check: scatter rugs removed, nightlights placed",
        ],
        evidence: evOt,
      },
    ],
    surgeries: [
      {
        id: "surg-right-tha",
        name: "Right Total Hip Replacement (Right THA)",
        date: "2021",
        laterality: "Right",
        jointTag: "Right Hip",
        prosthetic: true,
        notes: "Evaluate right hip for periprosthetic fracture",
        evidence: evRightHip,
      },
      {
        id: "surg-left-tka",
        name: "Left Total Knee Replacement (Left TKA)",
        date: "2018",
        laterality: "Left",
        jointTag: "Left Knee",
        prosthetic: true,
        notes: "Prosthetic left knee — check hardware alignment if knee pain",
        evidence: evLeftKnee,
      },
      {
        id: "surg-cataract",
        name: "Bilateral Cataract Extraction",
        date: "2020",
        laterality: "Bilateral",
        jointTag: "Bilateral",
        prosthetic: false,
        evidence: evCataract,
      },
    ],
    sources: summarizeSources(evidence),
    compatibility: SNAPSHOT_COMPATIBILITY,
    evidence,
  };
}

export function answerElderlyFallQuestion(question: string, s: ElderlyFallSnapshot): SnapshotAnswer {
  const q = question.toLowerCase();
  const who = `${s.patient.name} (${s.patient.age}${s.patient.sex}, ground-level fall)`;
  const bullets: SnapshotAnswer["bullets"] = [];
  let answer = "";

  const asksThinners = /(blood thinner|anticoag|warfarin|inr|aspirin|bleed|reversal|ct head)/.test(q);
  const asksBeers = /(beers|med|zolpidem|lorazepam|diphen|anticholinergic|benzo|fall risk|lisinopril)/.test(q);
  const asksTherapy = /(pt|ot|physical therapy|occupational therapy|walker|tug|adl|rehab|therapy)/.test(q);
  const asksJoints = /(surg|hip|knee|replacement|tha|tka|prosthe|lateral|joint|cataract)/.test(q);
  const asksSummary = /(fall & beers|summary|workup|overview|snapshot|review)/.test(q);

  const thinnerBullets = (): SnapshotAnswer["bullets"] => [
    {
      text:
        s.bloodThinners.length === 0
          ? `Active Blood Thinners: none found in the available chart. ${s.bloodThinnerSafety.text}`
          : `Active Blood Thinners: ${s.bloodThinners
              .map((b, i) => `${b.name} ${b.sig}`.trim() + (i === 0 && !/not documented/i.test(s.inrSummary.value) ? ` (${s.inrSummary.value}, ${s.inrSummary.target})` : ""))
              .join(" + ")}. ${s.bloodThinnerSafety.level === "info" ? "" : "⚠️ "}${s.bloodThinnerSafety.text}`,
      citations: dedupeCites([
        ...s.bloodThinners.flatMap((b) => cite(b.evidence)),
        ...(s.bloodThinners.length && !/not documented/i.test(s.inrSummary.value) ? cite(s.inrSummary.evidence) : []),
      ]),
    },
  ];

  const beersBullets = (): SnapshotAnswer["bullets"] =>
    s.medications.map((m) => ({
      text: `${m.name} — ${m.flagLabel}: ${m.rationale} (source: ${m.evidence.sourceEhr}).`,
      citations: cite(m.evidence),
    }));

  const therapyBullets = (): SnapshotAnswer["bullets"] =>
    s.therapyNotes.map((t) => ({
      text: `${t.title} (${t.date}, ${t.evidence.sourceEhr}): ${t.highlights.join("; ")}.`,
      citations: cite(t.evidence),
    }));

  const jointBullets = (): SnapshotAnswer["bullets"] => [
    {
      text:
        "Prior Surgeries & Joint Replacements: " +
        s.surgeries
          .map((x) => `${x.name} [${x.jointTag}] (${x.date}, ${x.evidence.sourceEhr})`)
          .join("; ") +
        ".",
      citations: s.surgeries.flatMap((x) => cite(x.evidence)),
    },
  ];

  if (!asksSummary && !asksThinners && !asksBeers && !asksTherapy && !asksJoints) {
    return snapshotAbstention(question, [
      ...s.bloodThinners.map((b) => b.evidence),
      s.inrSummary.evidence,
      ...s.medications.map((m) => m.evidence),
      ...s.therapyNotes.map((t) => t.evidence),
      ...s.surgeries.map((x) => x.evidence),
    ], "blood thinners/INR, Beers Criteria meds, PT/OT notes, joint replacements");
  }

  if (asksSummary) {
    answer = `Elderly Fall & Beers Criteria Workup for ${who} — pulled across ${s.sources.map((x) => x.sourceEhr).join(", ")}:`;
    bullets.push(...thinnerBullets(), ...beersBullets(), ...therapyBullets(), ...jointBullets());
  } else {
    if (asksThinners) bullets.push(...thinnerBullets());
    if (asksBeers) bullets.push(...beersBullets());
    if (asksTherapy) bullets.push(...therapyBullets());
    if (asksJoints) bullets.push(...jointBullets());
    answer = `Fall workup details for ${who}:`;
  }

  return { answer, bullets, citations: dedupeCites(bullets.flatMap((b) => b.citations)) };
}

// ---------------------------------------------------------------------------
// 2. OB/GYN — Camila304 Reyes (29F)
// ---------------------------------------------------------------------------

export function buildSyntheticObgynSnapshot(): ObgynSnapshot {
  const evBloodType = fhirEvidence({
    id: "snap-obgyn-blood-type",
    citationLabel: "Cerner · O-Neg / Ab Screen Neg",
    sourceEhr: "Oracle Health (Cerner)",
    sourceDetail: "Blood Bank",
    resourceType: "Observation",
    fhirId: "cerner-abo-rh-304",
    sourcePath: "Observation/cerner-abo-rh-304",
    resource: {
      resourceType: "Observation",
      id: "cerner-abo-rh-304",
      status: "final",
      code: {
        coding: [
          { system: "http://loinc.org", code: "882-1", display: "ABO and Rh group [Type] in Blood" },
          { system: "http://loinc.org", code: "890-4", display: "Blood group antibody screen" },
        ],
        text: "Blood Type & Type and Screen",
      },
      effectiveDateTime: "2026-10-04",
      valueString: "O-Negative (Rh-negative); Antibody Screen: Negative",
      note: [{ text: "Rh-negative: confirm RhoGAM eligibility for bleeding, invasive procedures, or 28 weeks gestation." }],
    },
  });

  const evLmp = fhirEvidence({
    id: "snap-obgyn-lmp",
    citationLabel: "Epic · LMP 2026-11-18",
    sourceEhr: "Epic",
    sourceDetail: "OB/GYN",
    resourceType: "Observation",
    fhirId: "epic-lmp-304",
    sourcePath: "Observation/epic-lmp-304",
    resource: {
      resourceType: "Observation",
      id: "epic-lmp-304",
      status: "final",
      code: {
        coding: [{ system: "http://loinc.org", code: "8665-2", display: "Last menstrual period start date" }],
        text: "Last Menstrual Period (LMP)",
      },
      valueDateTime: "2026-11-18",
      note: [{ text: "Regular 29-day cycles; 4w 4d since LMP — confirm quantitative beta-hCG / gestational context." }],
    },
  });

  const evTvus = fhirEvidence({
    id: "snap-obgyn-tvus",
    citationLabel: "Epic · Transvaginal US (2026-08-14)",
    sourceEhr: "Epic",
    sourceDetail: "Radiology / OB Ultrasound",
    resourceType: "DiagnosticReport",
    fhirId: "epic-tvus-304",
    sourcePath: "DiagnosticReport/epic-tvus-304",
    resource: {
      resourceType: "DiagnosticReport",
      id: "epic-tvus-304",
      status: "final",
      code: { text: "Transvaginal Pelvic Ultrasound (TVUS)" },
      effectiveDateTime: "2026-08-14",
      conclusion:
        "Anteverted normal-sized uterus; homogeneous endometrial stripe 8.2 mm; simple 2.4 cm right ovarian functional cyst with normal Doppler flow; no free fluid in cul-de-sac.",
    },
  });

  const evPap = fhirEvidence({
    id: "snap-obgyn-pap",
    citationLabel: "eCW · Pap NILM / HPV Neg",
    sourceEhr: "eClinicalWorks",
    sourceDetail: "Women's Health",
    resourceType: "DiagnosticReport",
    fhirId: "ecw-pap-304",
    sourcePath: "DiagnosticReport/ecw-pap-304",
    resource: {
      resourceType: "DiagnosticReport",
      id: "ecw-pap-304",
      status: "final",
      code: { text: "Cervical Cytology (Pap Smear) + High-Risk HPV Co-Test" },
      effectiveDateTime: "2025-06-10",
      conclusion: "NILM — Negative for intraepithelial lesion or malignancy. High-risk HPV co-test: Negative. Next routine screening due 2030 (5-year interval).",
    },
  });

  const evSti = fhirEvidence({
    id: "snap-obgyn-sti",
    citationLabel: "Cerner · STI Panel (All Neg)",
    sourceEhr: "Oracle Health (Cerner)",
    sourceDetail: "Lab",
    resourceType: "DiagnosticReport",
    fhirId: "cerner-sti-panel-304",
    sourcePath: "DiagnosticReport/cerner-sti-panel-304",
    resource: {
      resourceType: "DiagnosticReport",
      id: "cerner-sti-panel-304",
      status: "final",
      code: { text: "Comprehensive STI Screening Panel" },
      effectiveDateTime: "2026-09-22",
      conclusion: "Chlamydia NAAT: Negative; Gonorrhea NAAT: Negative; HIV 4th-gen Ag/Ab: Non-reactive; Syphilis RPR: Non-reactive; Hep B sAg: Non-reactive.",
    },
  });

  const evHgb = fhirEvidence({
    id: "snap-obgyn-hgb",
    citationLabel: "Cerner · Hgb 10.4 g/dL (LOW)",
    sourceEhr: "Oracle Health (Cerner)",
    sourceDetail: "Lab",
    resourceType: "Observation",
    fhirId: "cerner-hgb-304-latest",
    sourcePath: "Observation/cerner-hgb-304-latest",
    resource: {
      resourceType: "Observation",
      id: "cerner-hgb-304-latest",
      status: "final",
      code: { coding: [{ system: "http://loinc.org", code: "718-7", display: "Hemoglobin [Mass/volume] in Blood" }] },
      effectiveDateTime: "2026-12-18",
      valueQuantity: { value: 10.4, unit: "g/dL" },
      interpretation: [{ coding: [{ code: "L", display: "Low" }] }],
      referenceRange: [{ low: { value: 12.0 }, high: { value: 15.5 }, text: "12.0–15.5 g/dL" }],
      note: [{ text: "Hct 31.8%, MCV 78 fL (microcytic anemia)." }],
    },
  });

  const evHgbPrev = fhirEvidence({
    id: "snap-obgyn-hgb-prev",
    citationLabel: "Cerner · Prior Hgb 11.6 g/dL",
    sourceEhr: "Oracle Health (Cerner)",
    sourceDetail: "Lab",
    resourceType: "Observation",
    fhirId: "cerner-hgb-304-prev",
    sourcePath: "Observation/cerner-hgb-304-prev",
    resource: {
      resourceType: "Observation",
      id: "cerner-hgb-304-prev",
      status: "final",
      code: { coding: [{ system: "http://loinc.org", code: "718-7", display: "Hemoglobin [Mass/volume] in Blood" }] },
      effectiveDateTime: "2026-08-18",
      valueQuantity: { value: 11.6, unit: "g/dL" },
    },
  });

  const evidence = [evBloodType, evLmp, evTvus, evPap, evSti, evHgb, evHgbPrev];

  return {
    complaint: "obgyn",
    complaintLabel: "OB/GYN Instant Snapshot",
    patient: {
      name: "Camila304 Reyes",
      age: 29,
      sex: "F",
      mrn: "CR-304-OB",
      presentation: "OB/GYN acute / prenatal & gynecologic consult",
      arrivedAt: "2026-12-20T08:30:00Z",
    },
    bloodType: {
      aboRh: "O-Negative (Rh-negative)",
      antibodyScreen: "Negative",
      rhNegative: true,
      loinc: "882-1 / 890-4",
      date: "2026-10-04",
      safetyBanner: "Rh-negative: confirm RhoGAM eligibility for bleeding, procedures, or 28w gestation.",
      evidence: evBloodType,
    },
    lmp: {
      date: "2026-11-18",
      relativeText: "4w 4d ago",
      cycleNote: "Regular 29-day cycles",
      gestationalContext: "Confirm quantitative β-hCG / early gestational dating",
      loinc: "8665-2",
      evidence: evLmp,
    },
    tvus: {
      date: "2026-08-14",
      relativeText: "4 months ago",
      headline: "2.4 cm R Ovarian Cyst",
      headlineSub: "Simple functional · Anteverted uterus",
      findings: [
        { text: "Anteverted uterus; homogeneous endometrial stripe 8.2 mm" },
        { text: "Simple 2.4 cm right ovarian functional cyst (normal flow)", highlight: true },
        { text: "No free fluid in cul-de-sac" },
      ],
      evidence: evTvus,
    },
    papSmear: {
      date: "2025-06-10",
      cytology: "NILM",
      cytologyDetail: "Negative for intraepithelial lesion or malignancy",
      hpvCoTest: "HPV co-test Negative",
      nextDue: "Next routine screening due 2030 (5-year interval)",
      evidence: evPap,
    },
    stiPanel: {
      date: "2026-09-22",
      relativeText: "3 months ago",
      results: [
        { name: "Chlamydia", result: "Negative", status: "negative" },
        { name: "Gonorrhea", result: "Negative", status: "negative" },
        { name: "HIV 4th-gen", result: "Non-reactive", status: "negative" },
        { name: "Syphilis RPR", result: "Non-reactive", status: "negative" },
        { name: "Hep B sAg", result: "Non-reactive", status: "negative" },
      ],
      evidence: evSti,
    },
    hemoglobin: {
      title: "Last Hemoglobin",
      loinc: "718-7",
      valueDisplay: "10.4 g/dL",
      flag: "low",
      referenceText: "12.0–15.5 g/dL",
      hctDisplay: "Hct 31.8%",
      mcvDisplay: "MCV 78 fL (microcytic)",
      previousDisplay: "11.6 g/dL",
      intervalText: "4 months ago",
      deltaText: "Δ -1.2 g/dL",
      trend: "falling",
      evidence: evHgb,
      previousEvidence: evHgbPrev,
    },
    sources: summarizeSources(evidence),
    compatibility: SNAPSHOT_COMPATIBILITY,
    evidence,
  };
}

export function answerObgynQuestion(question: string, s: ObgynSnapshot): SnapshotAnswer {
  const q = question.toLowerCase();
  const who = `${s.patient.name} (${s.patient.age}${s.patient.sex}, OB/GYN consult)`;
  const bullets: SnapshotAnswer["bullets"] = [];
  let answer = "";

  const asksBlood = /(blood type|type and screen|t&s|rh|rhogam|antibody|o-?neg)/.test(q);
  const asksLmp = /(lmp|menstrual|period|cycle|gestation|preg)/.test(q);
  const asksTvus = /(ultrasound|tvus|transvaginal|cyst|ovary|uterus|endomet)/.test(q);
  const asksPap = /(pap|cytology|hpv|cervic|nilm)/.test(q);
  const asksSti = /(sti|std|chlamydia|gonorrhea|hiv|syphilis|rpr|hep b)/.test(q);
  const asksA1c = /\b(a1c|hba1c)\b|glycated/.test(q);
  const asksHgb = /(hemoglobin|hgb|hct|anemia|mcv|cbc|microcytic)/.test(q) && !asksA1c;
  const asksSummary = /(ob\/?gyn summary|summary|workup|overview|snapshot)/.test(q);

  const bloodBullet = () => ({
    text: `Blood Type & Type and Screen: ${s.bloodType.aboRh} · Antibody Screen ${s.bloodType.antibodyScreen} (LOINC ${s.bloodType.loinc}). ⚠️ ${s.bloodType.safetyBanner} — source: ${s.bloodType.evidence.sourceEhr}.`,
    citations: cite(s.bloodType.evidence),
  });
  const lmpBullet = () => ({
    text: `Last Menstrual Period (LMP): ${s.lmp.date} (${s.lmp.relativeText}; ${s.lmp.cycleNote}; ${s.lmp.gestationalContext}) — source: ${s.lmp.evidence.sourceEhr}.`,
    citations: cite(s.lmp.evidence),
  });
  const tvusBullet = () => ({
    text: `Last Transvaginal Ultrasound (${s.tvus.date}): ${s.tvus.findings.map((f) => f.text).join("; ")} — source: ${s.tvus.evidence.sourceEhr}.`,
    citations: cite(s.tvus.evidence),
  });
  const papBullet = () => ({
    text: `Pap Smear (${s.papSmear.date}): ${s.papSmear.cytology} (${s.papSmear.cytologyDetail}); ${s.papSmear.hpvCoTest}; ${s.papSmear.nextDue} — source: ${s.papSmear.evidence.sourceEhr}.`,
    citations: cite(s.papSmear.evidence),
  });
  const stiBullet = () => ({
    text: `STI Panel (${s.stiPanel.date}): ${s.stiPanel.results.map((r) => `${r.name} ${r.result}`).join(", ")} — source: ${s.stiPanel.evidence.sourceEhr}.`,
    citations: cite(s.stiPanel.evidence),
  });
  const hgbBullet = () => ({
    text: `Last Hemoglobin: ${s.hemoglobin.valueDisplay} (↓ LOW vs ref ${s.hemoglobin.referenceText}; ${s.hemoglobin.hctDisplay}, ${s.hemoglobin.mcvDisplay}; prev ${s.hemoglobin.previousDisplay} ${s.hemoglobin.intervalText}, ${s.hemoglobin.deltaText}) — source: ${s.hemoglobin.evidence.sourceEhr}.`,
    citations: dedupeCites([...cite(s.hemoglobin.evidence), ...cite(s.hemoglobin.previousEvidence)]),
  });

  if (!asksSummary && !asksBlood && !asksLmp && !asksTvus && !asksPap && !asksSti && !asksHgb) {
    return snapshotAbstention(question, [
      s.bloodType.evidence,
      s.lmp.evidence,
      s.tvus.evidence,
      s.papSmear.evidence,
      s.stiPanel.evidence,
      s.hemoglobin.evidence,
    ], "blood type/T&S, LMP, TVUS, Pap, STI panel, hemoglobin");
  }

  if (asksSummary) {
    answer = `OB/GYN Instant Snapshot for ${who} — 6 domains pulled across ${s.sources.map((x) => x.sourceEhr).join(", ")}:`;
    bullets.push(bloodBullet(), lmpBullet(), tvusBullet(), papBullet(), stiBullet(), hgbBullet());
  } else {
    if (asksBlood) bullets.push(bloodBullet());
    if (asksLmp) bullets.push(lmpBullet());
    if (asksTvus) bullets.push(tvusBullet());
    if (asksPap) bullets.push(papBullet());
    if (asksSti) bullets.push(stiBullet());
    if (asksHgb) bullets.push(hgbBullet());
    answer = `OB/GYN clinical details for ${who}:`;
  }

  return { answer, bullets, citations: dedupeCites(bullets.flatMap((b) => b.citations)) };
}

// ---------------------------------------------------------------------------
// 3. Pediatrics — Leo109 Park (7M)
// ---------------------------------------------------------------------------

export function buildSyntheticPediatricsSnapshot(): PediatricsSnapshot {
  const evVax = fhirEvidence({
    id: "snap-peds-immunizations",
    citationLabel: "State IIS / Epic · Immunizations",
    sourceEhr: "Epic",
    sourceDetail: "State IIS / Immunization Registry",
    resourceType: "Immunization",
    fhirId: "epic-iis-summary-109",
    sourcePath: "Immunization?patient=Leo109-Park",
    resource: {
      resourceType: "Bundle",
      id: "epic-iis-summary-109",
      type: "searchset",
      entry: [
        { resourceType: "Immunization", vaccineCode: "DTaP", series: "5/5", status: "completed" },
        { resourceType: "Immunization", vaccineCode: "IPV", series: "4/4", status: "completed" },
        { resourceType: "Immunization", vaccineCode: "MMR", series: "2/2", status: "completed" },
        { resourceType: "Immunization", vaccineCode: "Varicella", series: "2/2", status: "completed" },
        { resourceType: "Immunization", vaccineCode: "Hep B", series: "3/3", status: "completed" },
        { resourceType: "Immunization", vaccineCode: "PCV13", series: "4/4", status: "completed" },
        { resourceType: "ImmunizationRecommendation", vaccineCode: "Annual Influenza", forecastStatus: "due" },
      ],
    },
  });

  const evRadiusXray = fhirEvidence({
    id: "snap-peds-xray-radius",
    citationLabel: "Cerner · L Forearm X-Ray (8 mo ago)",
    sourceEhr: "Oracle Health (Cerner)",
    sourceDetail: "Pediatric Radiology",
    resourceType: "DiagnosticReport",
    fhirId: "cerner-xr-radius-109",
    sourcePath: "DiagnosticReport/cerner-xr-radius-109",
    resource: {
      resourceType: "DiagnosticReport",
      id: "cerner-xr-radius-109",
      status: "final",
      code: { text: "Left Distal Radius / Forearm X-Ray (3-view)" },
      effectiveDateTime: "2026-04-18",
      conclusion: "Nondisplaced buckle (torus) fracture of the left distal radius; completely healed on 4-week orthopedic follow-up.",
    },
  });

  const evChestXray = fhirEvidence({
    id: "snap-peds-xray-chest",
    citationLabel: "Epic · Chest X-Ray (18 mo ago)",
    sourceEhr: "Epic",
    sourceDetail: "Radiology",
    resourceType: "DiagnosticReport",
    fhirId: "epic-cxr-109",
    sourcePath: "DiagnosticReport/epic-cxr-109",
    resource: {
      resourceType: "DiagnosticReport",
      id: "epic-cxr-109",
      status: "final",
      code: { text: "Chest X-Ray (PA and Lateral, 2-view)" },
      effectiveDateTime: "2025-06-12",
      conclusion: "Mild peribronchial thickening consistent with viral reactive airway process; no focal consolidation, pneumothorax, or pleural effusion.",
    },
  });

  const evWeight = fhirEvidence({
    id: "snap-peds-weight",
    citationLabel: "eCW · Weight 23.4 kg",
    sourceEhr: "eClinicalWorks",
    sourceDetail: "Pediatrics",
    resourceType: "Observation",
    fhirId: "ecw-wt-109",
    sourcePath: "Observation/ecw-wt-109",
    resource: {
      resourceType: "Observation",
      id: "ecw-wt-109",
      status: "final",
      code: { coding: [{ system: "http://loinc.org", code: "29463-7", display: "Body weight" }] },
      effectiveDateTime: "2026-12-05",
      valueQuantity: { value: 23.4, unit: "kg" },
      note: [{ text: "51.6 lb — Acetaminophen 15 mg/kg = 350 mg; Ibuprofen 10 mg/kg = 234 mg." }],
    },
  });

  const evAllergy = fhirEvidence({
    id: "snap-peds-allergy",
    citationLabel: "eCW · Penicillin / Amoxicillin Allergy",
    sourceEhr: "eClinicalWorks",
    sourceDetail: "Pediatrics",
    resourceType: "AllergyIntolerance",
    fhirId: "ecw-allergy-pcn-109",
    sourcePath: "AllergyIntolerance/ecw-allergy-pcn-109",
    resource: {
      resourceType: "AllergyIntolerance",
      id: "ecw-allergy-pcn-109",
      clinicalStatus: { coding: [{ code: "active" }] },
      criticality: "high",
      code: { text: "Penicillin / Amoxicillin" },
      reaction: [{ manifestation: [{ text: "Urticaria (hives)" }], severity: "moderate" }],
    },
  });

  const evAlbuterol = fhirEvidence({
    id: "snap-peds-albuterol",
    citationLabel: "eCW · Albuterol HFA 90 mcg",
    sourceEhr: "eClinicalWorks",
    sourceDetail: "Pediatrics",
    resourceType: "MedicationRequest",
    fhirId: "ecw-medreq-albuterol-109",
    sourcePath: "MedicationRequest/ecw-medreq-albuterol-109",
    resource: {
      resourceType: "MedicationRequest",
      id: "ecw-medreq-albuterol-109",
      status: "active",
      medicationCodeableConcept: { text: "Albuterol HFA 90 mcg/actuation MDI" },
      dosageInstruction: [{ text: "2 puffs inhaled Q4-6H PRN wheezing or cough (with spacer)" }],
    },
  });

  const evidence = [evVax, evRadiusXray, evChestXray, evWeight, evAllergy, evAlbuterol];

  return {
    complaint: "pediatrics",
    complaintLabel: "Pediatrics Instant Snapshot",
    patient: {
      name: "Leo109 Park",
      age: 7,
      sex: "M",
      mrn: "LP-109-PED",
      presentation: "Pediatric urgent / ED visit",
      arrivedAt: "2026-12-20T08:45:00Z",
    },
    vaccinations: {
      summary: "Core childhood series up to date · Annual Influenza due",
      registryLabel: "State IIS / Epic Immunization Registry",
      pills: [
        { vaccine: "DTaP", series: "5/5", status: "up-to-date" },
        { vaccine: "IPV", series: "4/4", status: "up-to-date" },
        { vaccine: "MMR", series: "2/2", status: "up-to-date" },
        { vaccine: "Varicella", series: "2/2", status: "up-to-date" },
        { vaccine: "Hep B", series: "3/3", status: "up-to-date" },
        { vaccine: "PCV13", series: "4/4", status: "up-to-date" },
        { vaccine: "Annual Influenza", series: "Due", status: "due" },
      ],
      evidence: evVax,
    },
    xrays: [
      {
        id: "xr-radius",
        title: "Left Distal Radius / Forearm X-Ray",
        date: "2026-04-18",
        relativeText: "8 months ago",
        impression: "Nondisplaced buckle (torus) fracture, healed on follow-up",
        evidence: evRadiusXray,
      },
      {
        id: "xr-chest",
        title: "Chest X-Ray (2-view)",
        date: "2025-06-12",
        relativeText: "18 months ago",
        impression: "Mild peribronchial thickening, no focal consolidation or effusion",
        evidence: evChestXray,
      },
    ],
    weightAllergiesMeds: {
      weightKg: 23.4,
      weightLb: 51.6,
      weightDate: "2026-12-05",
      dosingHint: "Weight-based dosing: Acetaminophen 350 mg (15 mg/kg) · Ibuprofen 234 mg (10 mg/kg)",
      weightEvidence: evWeight,
      allergy: {
        substance: "Penicillin / Amoxicillin",
        reaction: "Hives",
        severity: "high",
        warning: "Documented hives to Penicillin / Amoxicillin — avoid beta-lactams.",
        evidence: evAllergy,
      },
      activeMed: {
        name: "Albuterol HFA 90 mcg inhaler",
        sig: "2 puffs Q4–6H PRN wheezing",
        indication: "Reactive airway / mild intermittent asthma",
        evidence: evAlbuterol,
      },
    },
    sources: summarizeSources(evidence),
    compatibility: SNAPSHOT_COMPATIBILITY,
    evidence,
  };
}

export function answerPediatricsQuestion(question: string, s: PediatricsSnapshot): SnapshotAnswer {
  const q = question.toLowerCase();
  const who = `${s.patient.name} (${s.patient.age}${s.patient.sex}, pediatric urgent/ED visit)`;
  const bullets: SnapshotAnswer["bullets"] = [];
  let answer = "";

  const asksVax = /(vaccin|immuniz|shot|dtap|mmr|flu|influenza|varicella|pcv|ipv|hep)/.test(q);
  const asksXray = /(x-?ray|imaging|fracture|radius|forearm|chest|cxr|radiol)/.test(q);
  const asksWeightMed = /(weight|kg|dose|dosing|allerg|penicillin|amoxicillin|hives|albuterol|med|inhaler)/.test(q);
  const asksSummary = /(pediatric summary|summary|workup|overview|snapshot)/.test(q);

  const vaxBullet = () => ({
    text: `Vaccinations (${s.vaccinations.registryLabel}): ${s.vaccinations.pills.map((p) => (p.status === "due" ? `${p.vaccine}: Due` : `${p.vaccine} ${p.series} ✓`)).join(", ")}.`,
    citations: cite(s.vaccinations.evidence),
  });
  const xrayBullets = () =>
    s.xrays.map((x) => ({
      text: `${x.title} (${x.relativeText}, ${x.evidence.sourceEhr}): ${x.impression}.`,
      citations: cite(x.evidence),
    }));
  const weightAllergyMedBullets = () => [
    {
      text: `Weight: ${s.weightAllergiesMeds.weightKg} kg (${s.weightAllergiesMeds.weightLb} lb, recorded ${s.weightAllergiesMeds.weightDate}) — ${s.weightAllergiesMeds.dosingHint}.`,
      citations: cite(s.weightAllergiesMeds.weightEvidence),
    },
    {
      text: `Allergy Alert: ${s.weightAllergiesMeds.allergy.substance} (${s.weightAllergiesMeds.allergy.reaction}) — ${s.weightAllergiesMeds.allergy.warning}`,
      citations: cite(s.weightAllergiesMeds.allergy.evidence),
    },
    {
      text: `Active Med: ${s.weightAllergiesMeds.activeMed.name} (${s.weightAllergiesMeds.activeMed.sig}) — source: ${s.weightAllergiesMeds.activeMed.evidence.sourceEhr}.`,
      citations: cite(s.weightAllergiesMeds.activeMed.evidence),
    },
  ];

  if (!asksSummary && !asksVax && !asksXray && !asksWeightMed) {
    return snapshotAbstention(question, [
      s.vaccinations.evidence,
      ...s.xrays.map((x) => x.evidence),
      s.weightAllergiesMeds.weightEvidence,
      s.weightAllergiesMeds.allergy.evidence,
      s.weightAllergiesMeds.activeMed.evidence,
    ], "vaccinations, prior X-rays, weight, allergies, active meds");
  }

  if (asksSummary) {
    answer = `Pediatrics Instant Snapshot for ${who} — pulled across ${s.sources.map((x) => x.sourceEhr).join(", ")}:`;
    bullets.push(vaxBullet(), ...xrayBullets(), ...weightAllergyMedBullets());
  } else {
    if (asksVax) bullets.push(vaxBullet());
    if (asksXray) bullets.push(...xrayBullets());
    if (asksWeightMed) bullets.push(...weightAllergyMedBullets());
    answer = `Pediatric chart details for ${who}:`;
  }

  return { answer, bullets, citations: dedupeCites(bullets.flatMap((b) => b.citations)) };
}

/**
 * Specialty snapshot question that matches none of the snapshot's domains and is not an overview:
 * abstain instead of dumping the whole snapshot. Citations stay empty (nothing supports the asked item).
 */
export function snapshotAbstention(
  question: string,
  evidence: readonly ({ id: string } | undefined)[],
  domains: string,
): SnapshotAnswer {
  const a = abstentionAnswer(question, [], {
    availableNote: `${domains} (${evidence.filter(Boolean).length} snapshot sources checked)`,
  });
  return { answer: a.answer, bullets: a.bullets, citations: [] };
}
