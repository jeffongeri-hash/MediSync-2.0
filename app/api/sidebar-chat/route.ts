// POST /api/sidebar-chat: Grounded clinical AI Q&A over a patient's FHIR bundle + OCR document.
// Routes to OpenAI-compatible LLM (MEDISYNC_LLM_BASE_URL), Anthropic Claude (ANTHROPIC_API_KEY),
// or the deterministic grounded clinical engine fallback. Never logs or exposes API keys.
// Streaming: stream:true (or Accept: text/event-stream) returns SSE events meta -> delta* -> done | error.
// mode: "auto" (hybrid, default) | "fhir" (deterministic only) | "llm" (LLM only).
import type { NextRequest } from "next/server";
import { z } from "zod";
import { guarded } from "@/http";
import { runClinicalSidebarChat, type QuickAction } from "@/lib/clinical-ai";
import {
  encodeSse,
  renderResponseText,
  runSidebarChatWithMode,
  streamSidebarChat,
  type SidebarChatMode,
  type SidebarStreamEvent,
} from "@/lib/clinical-stream";
import { routeSafetyQuestion } from "@/lib/safety-panel/hard-route";
import { registerServerSafetyPanelSources } from "@/lib/safety-panel/hard-route-server";
import type { PatientClinicalContext } from "@/lib/clinical-chart";
import { detectClinicalConflicts } from "@/lib/clinical-conflicts";
import { demoMode } from "@/security/roles";
import { resolveLiveSnapshotAnswer } from "@/lib/clinical-snapshot-live";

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
  /** Request Server-Sent Events streaming (or send Accept: text/event-stream). */
  stream: z.boolean().optional(),
  /** Benchmark/override routing: auto = hybrid two-tier, fhir = deterministic only, llm = LLM only. */
  mode: z.enum(["auto", "fhir", "llm"]).optional(),
  /** Answer specialty snapshot questions from the live FHIR R4 snapshot backend (Postgres / OpenEMR / OpenMRS). */
  liveSnapshot: z.boolean().optional(),
  /** Panel the caller pins above its chat, so hard-routed answers read the same records. */
  safetyPanelSource: z.enum(["chart", "specialty"]).optional(),
  /** Optional live patient (Postgres patient id or display name) for liveSnapshot requests. */
  snapshotPatient: z.string().max(200).optional(),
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

  registerServerSafetyPanelSources();
  // Hard route: code status, allergy and medication-conflict questions are answered deterministically
  // from the safety panel (zero AI) before any live-snapshot, LLM or other routing, JSON and SSE alike.
  const safety = await routeSafetyQuestion({
    question: parsed.data.question,
    action: parsed.data.action,
    context,
    snapshot: parsed.data.snapshot,
    liveSnapshot: parsed.data.liveSnapshot,
    snapshotPatient: parsed.data.snapshotPatient,
    safetyPanelSource: parsed.data.safetyPanelSource,
  });
  if (safety) {
    const safetyMode = (parsed.data.mode as SidebarChatMode | undefined) ?? "auto";
    const safetyStream =
      parsed.data.stream === true || (request.headers.get("accept") ?? "").includes("text/event-stream");
    if (safetyStream) {
      const events: SidebarStreamEvent[] = [
        {
          event: "meta",
          data: {
            route: "fhir-deterministic",
            mode: safetyMode,
            patientId: context.patientId,
            provider: safety.provider.kind,
            model: safety.provider.model,
            source: safety.source,
          },
        },
        { event: "delta", data: { text: renderResponseText(safety) } },
        {
          event: "done",
          data: {
            ...safety,
            route: "fhir-deterministic",
            mode: safetyMode,
            conflicts,
            ttftMs: 0,
            totalMs: 0,
            model: safety.provider.model,
            patientId: context.patientId,
          },
        },
      ];
      return new Response(events.map(encodeSse).join(""), {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }
    return Response.json(
      {
        ...safety,
        ...(parsed.data.mode && parsed.data.mode !== "auto" ? { route: "fhir-deterministic", mode: parsed.data.mode } : {}),
        conflicts,
      },
      { status: 200 },
    );
  }

  if (parsed.data.liveSnapshot === true) {
    const live = await resolveLiveSnapshotAnswer({
      question: parsed.data.question,
      snapshot: parsed.data.snapshot,
      action: parsed.data.action,
      patient: parsed.data.snapshotPatient,
    });
    if (live) return Response.json({ ...live, conflicts }, { status: 200 });
  }

  const mode = parsed.data.mode as SidebarChatMode | undefined;
  const wantsStream =
    parsed.data.stream === true || (request.headers.get("accept") ?? "").includes("text/event-stream");

  if (wantsStream) {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const ev of streamSidebarChat({
            question: parsed.data.question,
            context,
            conflicts,
            action: parsed.data.action as QuickAction | undefined,
            snapshot: parsed.data.snapshot,
            mode,
            signal: request.signal,
          })) {
            controller.enqueue(encoder.encode(encodeSse(ev)));
          }
        } catch {
          controller.enqueue(encoder.encode(encodeSse({ event: "error", data: { error: "stream failed" } })));
        } finally {
          controller.close();
        }
      },
    });
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  }

  if (mode && mode !== "auto") {
    // Explicit benchmark override. Default ("auto"/omitted) keeps the original JSON response unchanged.
    const result = await runSidebarChatWithMode({
      question: parsed.data.question,
      context,
      conflicts,
      action: parsed.data.action as QuickAction | undefined,
      snapshot: parsed.data.snapshot,
      mode,
    });
    return Response.json({ ...result, conflicts }, { status: 200 });
  }

  const result = await runClinicalSidebarChat({
    question: parsed.data.question,
    context,
    conflicts,
    action: parsed.data.action as QuickAction | undefined,
    snapshot: parsed.data.snapshot,
  });

  return Response.json({ ...result, conflicts }, { status: 200 });
});
