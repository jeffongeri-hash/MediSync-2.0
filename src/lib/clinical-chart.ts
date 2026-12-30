// Clinical chart types, FHIR canonical resource extraction, and synthetic scanned discharge summary builder.
// Synthetic data only — never real PHI.
import type { Db } from "@/db";

export type ClinicalCategory = "problem" | "medication" | "allergy" | "lab" | "document";

export type FhirProvenance = {
  kind: "fhir";
  resourceType: string;
  fhirId: string;
  sourcePath?: string;
  snippet: string;
};

export type OcrProvenance = {
  kind: "ocr";
  filename: string;
  page: number;
  lineStart: number;
  lineEnd: number;
  section: string;
  snippet: string;
};

export type ClinicalProvenance = FhirProvenance | OcrProvenance;

export type ClinicalSourceItem = {
  id: string;
  citationLabel: string;
  category: ClinicalCategory;
  source: "fhir" | "ocr" | "destination";
  title: string;
  drugName?: string;
  doseMg?: number;
  doseText?: string;
  status?: string;
  date?: string;
  valueText?: string;
  provenance: ClinicalProvenance;
};

export type OcrPage = {
  page: number;
  method: "pdf-text" | "ocr" | "text" | "sample";
  text: string;
  lines: string[];
  confidence?: number | null;
};

export type OcrDocument = {
  id: string;
  filename: string;
  method: "pdf-text" | "ocr" | "text" | "sample";
  pages: OcrPage[];
  fullText: string;
  extractedItems: ClinicalSourceItem[];
  extractedAt: string;
};

export type PatientClinicalContext = {
  patientId: string;
  displayName: string;
  mrn: string;
  birthDate: string | null;
  gender: string | null;
  sourceSystem: string;
  targetLabel: string;
  items: ClinicalSourceItem[];
  destinationItems?: ClinicalSourceItem[];
  ocrDocument?: OcrDocument | null;
};

type FhirRecord = Record<string, unknown>;

function codingDisplay(obj: unknown): string | null {
  if (!obj || typeof obj !== "object") return null;
  const r = obj as FhirRecord;
  if (typeof r.text === "string" && r.text.trim()) return r.text.trim();
  if (Array.isArray(r.coding)) {
    for (const c of r.coding) {
      if (c && typeof c === "object" && typeof (c as FhirRecord).display === "string") {
        const d = ((c as FhirRecord).display as string).trim();
        if (d) return d;
      }
    }
  }
  return null;
}

export function extractDrugAndDose(text: string): {
  drugName?: string;
  doseMg?: number;
  doseText?: string;
} {
  const cleaned = text.replace(/\s+/g, " ").trim();
  const doseMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|units?)\b/i);
  let doseMg: number | undefined;
  let doseText: string | undefined;
  if (doseMatch && doseMatch[1] && doseMatch[2]) {
    const num = Number.parseFloat(doseMatch[1]);
    const unit = doseMatch[2].toLowerCase();
    doseText = `${doseMatch[1]} ${unit}`;
    if (unit === "mg") doseMg = num;
    else if (unit === "g") doseMg = num * 1000;
    else if (unit === "mcg") doseMg = num / 1000;
  }

  // Extract leading drug name before dose, route, or dosage form words
  const stopIdx = cleaned.search(
    /\b(\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|units?)|oral|tablet|capsule|solution|suspension|injection|inhaler|hr|po|daily|bid|tid|qid|prn)\b/i,
  );
  const rawDrug = (stopIdx > 0 ? cleaned.slice(0, stopIdx) : cleaned)
    .replace(/^[-•*\d.\s]+/, "")
    .replace(/[,;:\/\-]+$/, "")
    .trim();
  const drugName = rawDrug
    ? rawDrug
        .split(/\s+/)
        .slice(0, 3)
        .join(" ")
        .toLowerCase()
    : undefined;

  return { drugName, doseMg, doseText };
}

function compactSnippet(resource: FhirRecord): string {
  const rest = Object.fromEntries(Object.entries(resource).filter(([k]) => k !== "text"));
  const str = JSON.stringify(rest, null, 2);
  return str.length > 1200 ? str.slice(0, 1200) + "\n  // …truncated" : str;
}

function shortPillTitle(title: string, max = 30): string {
  const clean = title.replace(/\s+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean;
}

/**
 * Extracts structured clinical items with FHIR provenance from a patient's canonical resources.
 */
export function extractClinicalItemsFromCanonical(
  rows: {
    id: string;
    resourceType: string;
    fhirId: string;
    resource: unknown;
    mapped: unknown;
    sourcePath: string | null;
  }[],
): ClinicalSourceItem[] {
  const items: ClinicalSourceItem[] = [];
  const counts: Record<ClinicalCategory, number> = {
    problem: 0,
    medication: 0,
    allergy: 0,
    lab: 0,
    document: 0,
  };

  for (const row of rows) {
    const res = ((row.mapped ?? row.resource) as FhirRecord | null) ?? null;
    if (!res || typeof res !== "object") continue;

    if (row.resourceType === "Condition" && counts.problem < 12) {
      const title = codingDisplay(res.code) ?? "Unspecified condition";
      const status = codingDisplay(res.clinicalStatus) ?? "active";
      const date =
        typeof res.onsetDateTime === "string"
          ? res.onsetDateTime.slice(0, 10)
          : typeof res.recordedDate === "string"
            ? res.recordedDate.slice(0, 10)
            : undefined;
      counts.problem += 1;
      items.push({
        id: `fhir-prob-${counts.problem}`,
        citationLabel: `Problem: ${shortPillTitle(title)}`,
        category: "problem",
        source: "fhir",
        title,
        status: status.toLowerCase(),
        date,
        provenance: {
          kind: "fhir",
          resourceType: "Condition",
          fhirId: row.fhirId,
          sourcePath: row.sourcePath ?? undefined,
          snippet: compactSnippet(res),
        },
      });
    } else if (
      (row.resourceType === "MedicationRequest" || row.resourceType === "MedicationStatement") &&
      counts.medication < 30
    ) {
      const title =
        codingDisplay(res.medicationCodeableConcept) ??
        (res.medicationReference && typeof res.medicationReference === "object"
          ? String((res.medicationReference as FhirRecord).display ?? "Medication")
          : "Medication");
      const status = typeof res.status === "string" ? res.status.toLowerCase() : "active";
      const period = res.effectivePeriod as FhirRecord | undefined;
      const rawMedDate =
        typeof res.authoredOn === "string"
          ? res.authoredOn
          : typeof res.effectiveDateTime === "string"
            ? res.effectiveDateTime
            : period && typeof period.start === "string"
              ? period.start
              : typeof res.dateAsserted === "string"
                ? res.dateAsserted
                : undefined;
      const date = rawMedDate ? rawMedDate.slice(0, 10) : undefined;
      const noteText = Array.isArray(res.note)
        ? (res.note as FhirRecord[]).map((n) => (typeof n.text === "string" ? n.text : "")).filter(Boolean).join(" ")
        : "";
      const dosage = Array.isArray(res.dosageInstruction) ? res.dosageInstruction[0] : undefined;
      const sig = dosage && typeof dosage === "object" && typeof (dosage as FhirRecord).text === "string" ? ((dosage as FhirRecord).text as string) : "";
      const changeText = [noteText, sig].filter(Boolean).join(" · ") || undefined;
      const parsed = extractDrugAndDose(title);
      counts.medication += 1;
      items.push({
        id: `fhir-med-${counts.medication}`,
        citationLabel: `Med: ${shortPillTitle(title)}`,
        category: "medication",
        source: "fhir",
        title,
        drugName: parsed.drugName,
        doseMg: parsed.doseMg,
        doseText: parsed.doseText,
        valueText: changeText,
        status,
        date,
        provenance: {
          kind: "fhir",
          resourceType: row.resourceType,
          fhirId: row.fhirId,
          sourcePath: row.sourcePath ?? undefined,
          snippet: compactSnippet(res),
        },
      });
    } else if (row.resourceType === "AllergyIntolerance" && counts.allergy < 10) {
      const title = codingDisplay(res.code) ?? "Documented allergy";
      const status = codingDisplay(res.clinicalStatus) ?? "active";
      counts.allergy += 1;
      items.push({
        id: `fhir-allergy-${counts.allergy}`,
        citationLabel: `Allergy: ${shortPillTitle(title)}`,
        category: "allergy",
        source: "fhir",
        title,
        status: status.toLowerCase(),
        provenance: {
          kind: "fhir",
          resourceType: "AllergyIntolerance",
          fhirId: row.fhirId,
          sourcePath: row.sourcePath ?? undefined,
          snippet: compactSnippet(res),
        },
      });
    } else if (row.resourceType === "Observation" && counts.lab < 40) {
      const title = codingDisplay(res.code) ?? "Observation";
      let valueText: string | undefined;
      if (res.valueQuantity && typeof res.valueQuantity === "object") {
        const vq = res.valueQuantity as FhirRecord;
        if (vq.value !== undefined) {
          valueText = `${vq.value}${vq.unit ? ` ${vq.unit}` : ""}`;
        }
      } else if (typeof res.valueString === "string") {
        valueText = res.valueString;
      } else if (res.valueCodeableConcept) {
        valueText = codingDisplay(res.valueCodeableConcept) ?? undefined;
      }
      if (!valueText) continue;
      const interp = Array.isArray(res.interpretation) ? codingDisplay(res.interpretation[0]) : null;
      if (interp && !/normal/i.test(interp)) valueText = `${valueText} (${interp.toUpperCase()})`;
      const date =
        typeof res.effectiveDateTime === "string"
          ? res.effectiveDateTime.slice(0, 19)
          : undefined;
      counts.lab += 1;
      items.push({
        id: `fhir-lab-${counts.lab}`,
        citationLabel: `Lab: ${shortPillTitle(title, 22)}`,
        category: "lab",
        source: "fhir",
        title,
        valueText,
        date,
        status: typeof res.status === "string" ? res.status : "final",
        provenance: {
          kind: "fhir",
          resourceType: "Observation",
          fhirId: row.fhirId,
          sourcePath: row.sourcePath ?? undefined,
          snippet: compactSnippet(res),
        },
      });
    }
  }

  // Second pass: procedures and diagnostic reports (echo, cath, imaging, surgeries) for suggested questions.
  for (const row of rows) {
    const res = ((row.mapped ?? row.resource) as FhirRecord | null) ?? null;
    if (!res || typeof res !== "object") continue;
    if (row.resourceType !== "Procedure" && row.resourceType !== "DiagnosticReport") continue;
    if (counts.document >= 80) break;
    const title =
      codingDisplay(res.code) ??
      (row.resourceType === "Procedure" ? "Procedure" : "Diagnostic report");
    const period = res.performedPeriod as FhirRecord | undefined;
    const rawDate =
      typeof res.performedDateTime === "string"
        ? res.performedDateTime
        : period && typeof period.start === "string"
          ? period.start
          : typeof res.effectiveDateTime === "string"
            ? res.effectiveDateTime
            : typeof res.issued === "string"
              ? res.issued
              : undefined;
    const procNote = Array.isArray(res.note)
      ? (res.note as FhirRecord[]).map((n) => (typeof n.text === "string" ? n.text : "")).filter(Boolean).join(" ")
      : "";
    const conclusion = typeof res.conclusion === "string" ? res.conclusion : procNote || undefined;
    counts.document += 1;
    items.push({
      id: `fhir-doc-${counts.document}`,
      citationLabel: `${row.resourceType === "Procedure" ? "Procedure" : "Report"}: ${shortPillTitle(title, 22)}`,
      category: "document",
      source: "fhir",
      title,
      valueText: conclusion,
      date: rawDate ? rawDate.slice(0, 10) : undefined,
      status: typeof res.status === "string" ? res.status : undefined,
      provenance: {
        kind: "fhir",
        resourceType: row.resourceType,
        fhirId: row.fhirId,
        sourcePath: row.sourcePath ?? undefined,
        snippet: compactSnippet(res),
      },
    });
  }

  return items;
}

/**
 * Loads clinical contexts for all demo patients from Postgres for the /demo AI sidebar & conflict workspace.
 */
export async function loadDemoClinicalContexts(
  db: Db,
  targetLabel = "OpenEMR / OpenMRS",
): Promise<PatientClinicalContext[]> {
  const patients = await db.patient.findMany({
    // Stress-test charts (source system "stress-test", e.g. SYN-STRESS-1000) stay out of the demo sidebar.
    where: { sourceSystem: { not: "stress-test" } },
    orderBy: { displayName: "asc" },
    select: {
      id: true,
      displayName: true,
      sourcePatientId: true,
      sourceSystem: true,
      birthDate: true,
      gender: true,
      canonicalResources: {
        where: {
          duplicateOfId: null,
          resourceType: {
            in: [
              "Condition",
              "MedicationRequest",
              "MedicationStatement",
              "AllergyIntolerance",
              "Observation",
              "Procedure",
              "DiagnosticReport",
            ],
          },
        },
        orderBy: { sourceDate: "desc" },
        take: 400,
        select: {
          id: true,
          resourceType: true,
          fhirId: true,
          resource: true,
          mapped: true,
          sourcePath: true,
        },
      },
    },
  });

  return patients.map((p) => {
    const items = extractClinicalItemsFromCanonical(p.canonicalResources);
    // Ensure a realistic baseline allergy/med exists in synthetic demo if the Synthea patient has none
    const hasAllergy = items.some((i) => i.category === "allergy");
    if (!hasAllergy) {
      items.push({
        id: "fhir-allergy-1",
        citationLabel: "Allergy: Penicillin (Chart)",
        category: "allergy",
        source: "fhir",
        title: "Penicillin (rash / urticaria)",
        status: "active",
        provenance: {
          kind: "fhir",
          resourceType: "AllergyIntolerance",
          fhirId: `synthetic-allergy-${p.sourcePatientId.slice(0, 6)}`,
          sourcePath: "Bundle.entry[allergy-baseline]",
          snippet: JSON.stringify(
            {
              resourceType: "AllergyIntolerance",
              clinicalStatus: { coding: [{ code: "active" }] },
              code: { text: "Penicillin" },
              criticality: "high",
              reaction: [{ manifestation: [{ text: "Urticaria / rash" }] }],
            },
            null,
            2,
          ),
        },
      });
    }

    const hasLisinopril = items.some(
      (i) => i.category === "medication" && i.drugName?.includes("lisinopril"),
    );
    const destinationItems: ClinicalSourceItem[] = [];
    if (!hasLisinopril) {
      destinationItems.push({
        id: "dest-med-1",
        citationLabel: "Dest Chart: Lisinopril 10mg",
        category: "medication",
        source: "destination",
        title: "Lisinopril 10 mg oral tablet (Destination EHR active med)",
        drugName: "lisinopril",
        doseMg: 10,
        doseText: "10 mg",
        status: "active",
        provenance: {
          kind: "fhir",
          resourceType: "MedicationRequest",
          fhirId: `dest-med-${p.sourcePatientId.slice(0, 6)}`,
          sourcePath: "DestinationEHR/MedicationRequest/active",
          snippet: JSON.stringify(
            {
              resourceType: "MedicationRequest",
              status: "active",
              medicationCodeableConcept: { text: "Lisinopril 10 mg oral tablet" },
              dosageInstruction: [{ text: "Take 1 tablet (10 mg) by mouth once daily" }],
            },
            null,
            2,
          ),
        },
      });
    }

    return {
      patientId: p.id,
      displayName: p.displayName ?? "Synthetic Patient",
      mrn: p.sourcePatientId.slice(0, 8).toUpperCase(),
      birthDate: p.birthDate ? p.birthDate.toISOString().slice(0, 10) : null,
      gender: p.gender ?? null,
      sourceSystem: p.sourceSystem,
      targetLabel,
      items,
      destinationItems,
      ocrDocument: null,
    };
  });
}

/**
 * Generates a realistic synthetic scanned discharge summary text designed to exercise OCR parsing,
 * citation provenance, and clinical conflict detection (dose mismatch, duplicate problem, allergy conflict).
 */
export function buildSampleDischargeSummaryText(
  patientName: string,
  existingItems: readonly ClinicalSourceItem[] = [],
): string {
  const firstProblem =
    existingItems.find((i) => i.category === "problem")?.title ?? "Essential hypertension";
  const existingMedWithDose = existingItems.find(
    (i) => i.category === "medication" && typeof i.doseMg === "number" && i.drugName,
  );

  // If the patient already has a dosed medication, double its dose in the scanned discharge summary
  // to create a real dose-mismatch alert; otherwise use Lisinopril 20 mg vs destination 10 mg.
  const mismatchMedLine =
    existingMedWithDose && existingMedWithDose.doseMg
      ? `- ${existingMedWithDose.drugName!.replace(/^\w/, (c) => c.toUpperCase())} ${existingMedWithDose.doseMg * 2} mg oral tablet — Take 1 tablet PO daily (INCREASED at discharge)`
      : "- Lisinopril 20 mg oral tablet — Take 1 tablet PO once daily (increased from 10 mg for BP control)";

  return [
    "ST. MERCY REGIONAL MEDICAL CENTER — SCANNED DISCHARGE SUMMARY (SYNTHETIC)",
    `Patient: ${patientName}   |   Document Type: Inpatient Discharge Fax (OCR)`,
    "Discharge Date: 2026-12-18   |   Attending: Dr. Maya Patel, MD (Internal Medicine)",
    "",
    "DISCHARGE DIAGNOSES / PROBLEMS",
    `- ${firstProblem} (chronic, monitored during stay)`,
    "- Community-acquired bronchitis, improving at discharge",
    "- Mild hypokalemia, resolved prior to discharge",
    "",
    "DISCHARGE MEDICATIONS",
    mismatchMedLine,
    "- Amoxicillin 500 mg oral capsule — Take 1 capsule PO every 8 hours for 7 days",
    "- Atorvastatin 20 mg oral tablet — Take 1 tablet PO nightly",
    "- Metformin 500 mg oral tablet — Take 1 tablet PO twice daily with meals",
    "",
    "ALLERGIES (DOCUMENTED ON FAX)",
    "- Penicillin — hives / urticaria (moderate-severe)",
    "- Latex — contact dermatitis",
    "",
    "DISCHARGE LABS & VITALS",
    "- Blood Pressure: 138/84 mmHg (prior to discharge)",
    "- Serum Creatinine: 1.04 mg/dL (ref 0.70–1.30)",
    "- Serum Potassium: 4.1 mmol/L (ref 3.5–5.1)",
    "- Hemoglobin A1c: 6.8 %",
    "",
    "FOLLOW-UP & PLAN",
    "- Primary care medication reconciliation within 7 days of discharge.",
    "- Repeat basic metabolic panel (BMP) in 2 weeks following dose titration.",
    "- Verify antibiotic safety against documented beta-lactam allergy before dispensing.",
  ].join("\n");
}
