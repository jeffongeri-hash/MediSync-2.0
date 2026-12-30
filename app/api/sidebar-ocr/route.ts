// POST /api/sidebar-ocr: Extracts text and structured clinical items with page/line provenance
// from an uploaded PDF/image/text note OR loads a realistic synthetic scanned discharge summary.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { guarded } from "@/http";
import {
  buildSampleDischargeSummaryText,
  type ClinicalSourceItem,
} from "@/lib/clinical-chart";
import { buildOcrDocumentFromText, extractUploadedDocument } from "@/lib/clinical-ocr";
import { demoMode } from "@/security/roles";

export const dynamic = "force-dynamic";

const sampleSchema = z.object({
  sample: z.literal(true),
  patientName: z.string().min(1).max(120).default("Synthetic Patient"),
  existingItems: z.array(z.any()).optional(),
});

export const POST = guarded("POST /api/sidebar-ocr", async (request: NextRequest) => {
  if (!demoMode()) {
    return Response.json({ error: "Demo mode is required for OCR extraction." }, { status: 403 });
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData().catch(() => null);
    if (!form) {
      return Response.json({ error: "Could not parse multipart upload." }, { status: 400 });
    }
    const file = form.get("file");
    if (!(file instanceof File)) {
      return Response.json({ error: "Missing 'file' upload field." }, { status: 400 });
    }
    const buf = Buffer.from(await file.arrayBuffer());
    const extracted = await extractUploadedDocument(
      buf,
      file.name || "scanned-document.pdf",
      file.type || "application/octet-stream",
    );
    if (!extracted.ok) {
      return Response.json({ ok: false, error: extracted.error }, { status: 422 });
    }
    return Response.json({ ok: true, document: extracted.document }, { status: 200 });
  }

  const raw = await request.json().catch(() => null);
  const parsed = sampleSchema.safeParse(raw);
  if (!parsed.success) {
    return Response.json(
      { error: "Expected multipart file upload or { sample: true, patientName }" },
      { status: 400 },
    );
  }

  const text = buildSampleDischargeSummaryText(
    parsed.data.patientName,
    (parsed.data.existingItems ?? []) as ClinicalSourceItem[],
  );
  const document = buildOcrDocumentFromText(
    text,
    "st-mercy-discharge-summary-scan.pdf",
    "sample",
  );
  return Response.json({ ok: true, document }, { status: 200 });
});
