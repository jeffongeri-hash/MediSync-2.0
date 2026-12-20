// Per-target document shape. US Core is the baseline. Epic and Oracle Health (Cerner) R4 follow their public
// document-write examples as far as those are remembered: Epic wants a Binary the DocumentReference points at;
// Oracle Health wants the bytes inline. Neither was re-checked against a live sandbox (docs/NOTES.md).
import { fullUrlFor } from "@/export/bundle";
import { TARGET_PROFILE } from "@/export/us-core";
import { ATTACHMENT_URN_PREFIX } from "@/ingest/attachments";

export { ATTACHMENT_URN_PREFIX };

export const OUTPUT_PROFILES = ["us-core", "epic", "oracle"] as const;
export type OutputProfile = (typeof OUTPUT_PROFILES)[number];

export function isOutputProfile(v: string): v is OutputProfile {
  return (OUTPUT_PROFILES as readonly string[]).includes(v);
}

/** Stored on transfer jobs. us-core keeps the existing versioned label. */
export function profileLabel(profile: OutputProfile): string {
  if (profile === "epic") return "epic-r4";
  if (profile === "oracle") return "oracle-r4";
  return TARGET_PROFILE;
}

export type DocumentFate = {
  resourceType: string;
  fhirId: string;
  contentType: string | null;
  disposition: "carried" | "converted" | "lost";
  reason: string;
};

type Json = Record<string, unknown>;
type Bytes = ReadonlyMap<string, Buffer>;

const NOTE_CATEGORY = {
  coding: [
    {
      system: "http://hl7.org/fhir/us/core/CodeSystem/us-core-documentreference-category",
      code: "clinical-note",
    },
  ],
};

function isRecord(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function attachmentNodes(resource: Json): Json[] {
  const out: Json[] = [];
  if (Array.isArray(resource.content)) {
    for (const item of resource.content) {
      if (isRecord(item) && isRecord(item.attachment)) out.push(item.attachment);
    }
  }
  if (Array.isArray(resource.presentedForm)) {
    for (const form of resource.presentedForm) {
      if (isRecord(form)) out.push(form);
    }
  }
  return out;
}

/**
 * Puts stored attachment bytes onto an export copy. Epic emits a Binary and points the attachment at it.
 * US Core and Oracle Health put the bytes inline. Returns extra Binary resources to POST with the bundle.
 */
export function placeAttachments(
  resource: Json,
  profile: OutputProfile,
  fhirId: string,
  bytes: Bytes,
): { binaries: { fullUrl: string; resource: Json }[]; fates: DocumentFate[] } {
  const type = typeof resource.resourceType === "string" ? resource.resourceType : "Resource";
  const nodes = attachmentNodes(resource);
  if (nodes.length === 0) return { binaries: [], fates: [] };
  if (type === "DocumentReference" && !Array.isArray(resource.category)) resource.category = [NOTE_CATEGORY];
  const binaries: { fullUrl: string; resource: Json }[] = [];
  const fates: DocumentFate[] = [];
  nodes.forEach((att, i) => {
    const contentType = typeof att.contentType === "string" ? att.contentType : null;
    const url = typeof att.url === "string" ? att.url : "";
    const hash = url.startsWith(ATTACHMENT_URN_PREFIX) ? url.slice(ATTACHMENT_URN_PREFIX.length) : null;
    const raw = hash ? bytes.get(hash) : undefined;
    if (!raw) {
      fates.push({
        resourceType: type,
        fhirId,
        contentType,
        disposition: "lost",
        reason: hash ? "attachment bytes were not stored" : "no attachment content",
      });
      return;
    }
    if (!contentType && profile === "oracle") {
      fates.push({
        resourceType: type,
        fhirId,
        contentType: null,
        disposition: "lost",
        reason: "contentType is required for an Oracle Health document",
      });
      return;
    }
    const b64 = raw.toString("base64");
    if (profile === "epic") {
      const id = `bin-${(hash ?? "x").slice(0, 16)}-${i}`;
      const fullUrl = fullUrlFor(`Binary/${fhirId}/${id}`);
      binaries.push({
        fullUrl,
        resource: {
          resourceType: "Binary",
          contentType: contentType ?? "application/octet-stream",
          data: b64,
        },
      });
      att.url = fullUrl;
      delete att.data;
      fates.push({
        resourceType: type,
        fhirId,
        contentType,
        disposition: "converted",
        reason: "bytes moved to a Binary, which is how Epic's document write examples point at content",
      });
      return;
    }
    const inlineType = contentType ?? "application/octet-stream";
    att.contentType = inlineType;
    att.data = b64;
    if (url.startsWith(ATTACHMENT_URN_PREFIX)) delete att.url;
    fates.push({
      resourceType: type,
      fhirId,
      contentType: inlineType,
      disposition: "carried",
      reason:
        profile === "oracle"
          ? "inline attachment data, which is how Oracle Health document examples carry content"
          : "inline attachment data on the US Core resource",
    });
  });
  return { binaries, fates };
}

/** So the element diff scores a sealed attachment as kept once the export has put the bytes back. */
export function alignStoredAttachments(source: Json, exported: Json | null): Json {
  if (!exported) return source;
  const copy = structuredClone(source);
  const before = attachmentNodes(copy);
  const after = attachmentNodes(exported);
  before.forEach((att, i) => {
    const url = typeof att.url === "string" ? att.url : "";
    const exp = after[i];
    if (!url.startsWith(ATTACHMENT_URN_PREFIX) || !exp) return;
    if (typeof exp.data === "string") {
      att.data = exp.data;
      delete att.url;
      if (typeof exp.contentType === "string") att.contentType = exp.contentType;
    } else if (typeof exp.url === "string") {
      att.url = exp.url;
      delete att.data;
    }
  });
  return copy;
}
