// POST /api/sidebar-note: Packages a clinician-edited Transfer / SOAP Note into a FHIR R4
// DocumentReference ready to attach to the target EHR transfer bundle.
import { createHash, randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { guarded } from "@/http";
import { demoMode } from "@/security/roles";

export const dynamic = "force-dynamic";

const noteSchema = z.object({
  patientId: z.string().min(1).max(120),
  patientName: z.string().min(1).max(160),
  targetLabel: z.string().min(1).max(120).default("Target EHR"),
  format: z.enum(["transfer", "soap"]).default("transfer"),
  noteTitle: z.string().min(1).max(160).optional(),
  noteText: z.string().min(10).max(20_000),
});

export const POST = guarded("POST /api/sidebar-note", async (request: NextRequest) => {
  if (!demoMode()) {
    return Response.json({ error: "Demo mode is required for sidebar notes." }, { status: 403 });
  }

  const raw = await request.json().catch(() => null);
  const parsed = noteSchema.safeParse(raw);
  if (!parsed.success) {
    return Response.json({ error: "Invalid transfer note payload." }, { status: 400 });
  }

  const { patientId, patientName, targetLabel, format, noteText } = parsed.data;
  const now = new Date().toISOString();
  const docId = `medisync-note-${randomUUID().slice(0, 8)}`;
  const sha256 = createHash("sha256").update(noteText, "utf8").digest("hex");
  const title =
    parsed.data.noteTitle ??
    (format === "soap"
      ? `MediSync Clinical SOAP Note — ${patientName}`
      : `MediSync Transfer Summary — ${patientName}`);

  const loinc =
    format === "soap"
      ? { code: "11506-3", display: "Progress note" }
      : { code: "18761-7", display: "Transfer summary note" };

  const documentReference = {
    resourceType: "DocumentReference",
    id: docId,
    status: "current",
    docStatus: "preliminary",
    type: {
      coding: [
        {
          system: "http://loinc.org",
          code: loinc.code,
          display: loinc.display,
        },
      ],
      text: loinc.display,
    },
    subject: {
      reference: `Patient/${patientId}`,
      display: patientName,
    },
    date: now,
    description: title,
    content: [
      {
        attachment: {
          contentType: "text/plain; charset=utf-8",
          data: Buffer.from(noteText, "utf8").toString("base64"),
          title,
          creation: now,
          size: Buffer.byteLength(noteText, "utf8"),
        },
      },
    ],
  };

  return Response.json(
    {
      ok: true,
      documentReference,
      sha256,
      targetLabel,
      attachedAt: now,
    },
    { status: 200 },
  );
});
