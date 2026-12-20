// POST /api/sidebar-chat: Grounded clinical AI Q&A over a patient's FHIR bundle + OCR document.
// Routes to OpenAI-compatible LLM (MEDISYNC_LLM_BASE_URL), Anthropic Claude (ANTHROPIC_API_KEY),
// or the deterministic grounded clinical engine fallback. Never logs or exposes API keys.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { guarded } from "@/http";
import { runClinicalSidebarChat, type QuickAction } from "@/lib/clinical-ai";
import type { PatientClinicalContext } from "@/lib/clinical-chart";
import { detectClinicalConflicts } from "@/lib/clinical-conflicts";
import { demoMode } from "@/security/roles";

export const dynamic = "force-dynamic";

const provenanceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("fhir"),
    resourceType: z.string(),
    fhirId: z.string(),
    sourcePath: z.string().optional(),
    snippet: z.string(),
  }),
  z.object({
    kind: z.literal("ocr"),
    filename: z.string(),
    page: z.number(),
    lineStart: z.number(),
    lineEnd: z.number(),
    section: z.string(),
    snippet: z.string(),
  }),
]);

const itemSchema = z.object({
  id: z.string(),
  citationLabel: z.string(),
  category: z.enum(["problem", "medication", "allergy", "lab", "document"]),
  source: z.enum(["fhir", "ocr", "destination"]),
  title: z.string(),
  drugName: z.string().optional(),
  doseMg: z.number().optional(),
  doseText: z.string().optional(),
  status: z.string().optional(),
  date: z.string().optional(),
  valueText: z.string().optional(),
  provenance: provenanceSchema,
});

const ocrDocSchema = z.object({
  id: z.string(),
  filename: z.string(),
  method: z.enum(["pdf-text", "ocr", "text", "sample"]),
  pages: z.array(
    z.object({
      page: z.number(),
      method: z.enum(["pdf-text", "ocr", "text", "sample"]),
      text: z.string(),
      lines: z.array(z.string()),
      confidence: z.number().nullable().optional(),
    }),
  ),
  fullText: z.string(),
  extractedItems: z.array(itemSchema),
  extractedAt: z.string(),
});

const contextSchema = z.object({
  patientId: z.string(),
  displayName: z.string(),
  mrn: z.string(),
  birthDate: z.string().nullable(),
  gender: z.string().nullable(),
  sourceSystem: z.string(),
  targetLabel: z.string(),
  items: z.array(itemSchema),
  destinationItems: z.array(itemSchema).optional(),
  ocrDocument: ocrDocSchema.nullable().optional(),
});

const bodySchema = z.object({
  question: z.string().min(1).max(1200),
  action: z
    .enum(["problems", "meds", "allergies", "labs", "scanned_docs", "conflicts", "transfer_note", "chest_pain_workup", "elderly_fall_workup", "obgyn_summary", "pediatric_summary", "free_text"])
    .optional(),
  context: contextSchema,
  snapshot: z.enum(["chest-pain", "elderly-fall", "obgyn", "pediatrics"]).optional(),
});

export const POST = guarded("POST /api/sidebar-chat", async (request: NextRequest) => {
  if (!demoMode()) {
    return Response.json({ error: "Demo mode is required for sidebar chat." }, { status: 403 });
  }
  const raw = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid sidebar chat payload.", details: parsed.error.issues.slice(0, 3) },
      { status: 400 },
    );
  }

  const context = parsed.data.context as PatientClinicalContext;
  const conflicts = detectClinicalConflicts({
    fhirItems: context.items,
    ocrItems: context.ocrDocument?.extractedItems ?? [],
    destinationItems: context.destinationItems ?? [],
  });

  const result = await runClinicalSidebarChat({
    question: parsed.data.question,
    context,
    conflicts,
    action: parsed.data.action as QuickAction | undefined,
    snapshot: parsed.data.snapshot,
  });

  return Response.json({ ...result, conflicts }, { status: 200 });
});
