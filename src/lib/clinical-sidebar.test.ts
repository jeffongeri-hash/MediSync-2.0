import { describe, expect, it } from "vitest";
import {
  draftTransferSoapNote,
  resolveClinicalAiProvider,
  runClinicalSidebarChat,
  runDeterministicClinicalChat,
} from "./clinical-ai";
import {
  buildSampleDischargeSummaryText,
  type ClinicalSourceItem,
  type PatientClinicalContext,
} from "./clinical-chart";
import { detectClinicalConflicts } from "./clinical-conflicts";
import { buildOcrDocumentFromText } from "./clinical-ocr";

const baseFhirItems: ClinicalSourceItem[] = [
  {
    id: "fhir-prob-1",
    citationLabel: "Problem: Essential hypertension",
    category: "problem",
    source: "fhir",
    title: "Essential hypertension",
    status: "active",
    provenance: {
      kind: "fhir",
      resourceType: "Condition",
      fhirId: "cond-1",
      snippet: '{"resourceType":"Condition","code":{"text":"Essential hypertension"}}',
    },
  },
  {
    id: "fhir-med-1",
    citationLabel: "Med: Lisinopril 10 mg",
    category: "medication",
    source: "fhir",
    title: "Lisinopril 10 mg oral tablet",
    drugName: "lisinopril",
    doseMg: 10,
    doseText: "10 mg",
    status: "active",
    provenance: {
      kind: "fhir",
      resourceType: "MedicationRequest",
      fhirId: "med-1",
      snippet: '{"resourceType":"MedicationRequest","medicationCodeableConcept":{"text":"Lisinopril 10 mg oral tablet"}}',
    },
  },
  {
    id: "fhir-allergy-1",
    citationLabel: "Allergy: Penicillin",
    category: "allergy",
    source: "fhir",
    title: "Penicillin (rash / urticaria)",
    status: "active",
    provenance: {
      kind: "fhir",
      resourceType: "AllergyIntolerance",
      fhirId: "alg-1",
      snippet: '{"resourceType":"AllergyIntolerance","code":{"text":"Penicillin"}}',
    },
  },
  {
    id: "fhir-lab-1",
    citationLabel: "Lab: Serum Creatinine",
    category: "lab",
    source: "fhir",
    title: "Serum Creatinine",
    valueText: "1.02 mg/dL",
    status: "final",
    provenance: {
      kind: "fhir",
      resourceType: "Observation",
      fhirId: "obs-1",
      snippet: '{"resourceType":"Observation","code":{"text":"Serum Creatinine"}}',
    },
  },
];

describe("OCR extraction and provenance linking", () => {
  it("parses synthetic discharge summary into structured items with page and line numbers", () => {
    const text = buildSampleDischargeSummaryText("Arline53 Synthetic", baseFhirItems);
    const doc = buildOcrDocumentFromText(text, "discharge-scan.pdf", "sample");

    expect(doc.pages).toHaveLength(1);
    expect(doc.extractedItems.length).toBeGreaterThanOrEqual(8);

    const amox = doc.extractedItems.find((i) => i.drugName?.includes("amoxicillin"));
    expect(amox).toBeDefined();
    expect(amox?.category).toBe("medication");
    expect(amox?.doseMg).toBe(500);
    expect(amox?.provenance.kind).toBe("ocr");
    if (amox?.provenance.kind === "ocr") {
      expect(amox.provenance.page).toBe(1);
      expect(amox.provenance.lineStart).toBeGreaterThan(5);
      expect(amox.provenance.section).toBe("Medications");
      expect(amox.provenance.snippet).toContain("Amoxicillin");
    }
    expect(amox?.citationLabel).toMatch(/^PDF p\.1 §Medications:/);
  });
});

describe("clinical conflict & duplicate detection", () => {
  it("flags allergy-medication conflict, dose mismatch, and duplicate problem", () => {
    const text = buildSampleDischargeSummaryText("Arline53 Synthetic", baseFhirItems);
    const ocrDoc = buildOcrDocumentFromText(text, "discharge-scan.pdf", "sample");

    const conflicts = detectClinicalConflicts({
      fhirItems: baseFhirItems,
      ocrItems: ocrDoc.extractedItems,
    });

    const allergyConflict = conflicts.find((c) => c.kind === "allergy_medication");
    expect(allergyConflict).toBeDefined();
    expect(allergyConflict?.severity).toBe("critical");
    expect(allergyConflict?.title.toLowerCase()).toContain("amoxicillin");
    expect(allergyConflict?.citations.length).toBe(2);

    const doseMismatch = conflicts.find((c) => c.kind === "dose_mismatch");
    expect(doseMismatch).toBeDefined();
    expect(doseMismatch?.severity).toBe("warning");
    expect(doseMismatch?.title.toLowerCase()).toContain("lisinopril");
    expect(doseMismatch?.title).toContain("10 mg");
    expect(doseMismatch?.title).toContain("20 mg");

    const dupProblem = conflicts.find(
      (c) => c.kind === "duplicate" && c.title.toLowerCase().includes("hypertension"),
    );
    expect(dupProblem).toBeDefined();
  });

  it("flags missing required clinical categories when a chart is incomplete", () => {
    const conflicts = detectClinicalConflicts({
      fhirItems: [baseFhirItems[0]!],
    });
    const missing = conflicts.find((c) => c.kind === "missing_category");
    expect(missing).toBeDefined();
    expect(missing?.title).toContain("Medications");
    expect(missing?.title).toContain("Allergies");
  });
});

describe("clinical AI provider routing & deterministic grounded chat", () => {
  it("routes across OpenAI-compatible, Anthropic Claude, and local grounded fallback", () => {
    const custom = resolveClinicalAiProvider({
      MEDISYNC_LLM_BASE_URL: "http://localhost:8000/v1/",
      MEDISYNC_LLM_MODEL: "medgemma-27b-it",
      ANTHROPIC_API_KEY: "sk-ant-test",
    });
    expect(custom.kind).toBe("openai-compatible");
    expect(custom.model).toBe("medgemma-27b-it");
    expect(custom.baseUrl).toBe("http://localhost:8000/v1");

    const claude = resolveClinicalAiProvider({
      ANTHROPIC_API_KEY: "sk-ant-test",
      MEDISYNC_ANTHROPIC_MODEL: "claude-sonnet-4-20250514",
    });
    expect(claude.kind).toBe("anthropic");
    expect(claude.label).toBe("Claude · Grounded");
    expect(claude.model).toBe("claude-sonnet-4-20250514");

    const local = resolveClinicalAiProvider({});
    expect(local.kind).toBe("local-grounded");
    expect(local.label).toBe("Local Grounded Engine");
  });

  it("returns grounded cited answers for conflicts and scanned documents", async () => {
    const text = buildSampleDischargeSummaryText("Arline53 Synthetic", baseFhirItems);
    const ocrDoc = buildOcrDocumentFromText(text, "discharge-scan.pdf", "sample");
    const ctx: PatientClinicalContext = {
      patientId: "pat-1",
      displayName: "Arline53 Synthetic",
      mrn: "SYN12345",
      birthDate: "1974-05-12",
      gender: "female",
      sourceSystem: "synthea",
      targetLabel: "OpenEMR",
      items: baseFhirItems,
      ocrDocument: ocrDoc,
    };
    const conflicts = detectClinicalConflicts({
      fhirItems: ctx.items,
      ocrItems: ocrDoc.extractedItems,
    });

    const det = runDeterministicClinicalChat("Flag conflicts", ctx, conflicts, "conflicts");
    expect(det.bullets.length).toBeGreaterThanOrEqual(2);
    expect(det.citations.length).toBeGreaterThanOrEqual(2);

    const chatRes = await runClinicalSidebarChat({
      question: "What changed in the scanned discharge summary?",
      context: ctx,
      conflicts,
      action: "scanned_docs",
      env: {},
    });
    expect(chatRes.provider.kind).toBe("local-grounded");
    expect(chatRes.bullets.length).toBeGreaterThan(0);
    expect(chatRes.citations.some((c) => c.itemId.startsWith("ocr-"))).toBe(true);

    const soap = draftTransferSoapNote(ctx, conflicts, "soap");
    expect(soap).toContain("CLINICAL SOAP HANDOFF NOTE");
    expect(soap).toContain("Allergy–Medication Conflict");
  });
});
