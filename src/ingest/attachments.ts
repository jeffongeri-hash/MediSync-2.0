// Pulls attachment bytes out of a resource before it is stored. The canonical JSON keeps a urn pointer;
// the bytes go to the encrypted attachments table.
import { createHash } from "node:crypto";

export const ATTACHMENT_URN_PREFIX = "urn:medisync:attachment:";

export type HeldAttachment = {
  sha256: string;
  contentType: string;
  bytes: Buffer;
};

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function take(att: Record<string, unknown>, held: HeldAttachment[]): void {
  const data = att.data;
  if (typeof data !== "string" || data.trim() === "") return;
  const bytes = Buffer.from(data, "base64");
  if (bytes.length === 0) return;
  const hash = sha256(bytes);
  const contentType = typeof att.contentType === "string" ? att.contentType : "application/octet-stream";
  held.push({ sha256: hash, contentType, bytes });
  att.contentType = contentType;
  att.url = `${ATTACHMENT_URN_PREFIX}${hash}`;
  delete att.data;
}

/** Removes inline attachment data from DocumentReference.content and DiagnosticReport.presentedForm. */
export function detachPayloads<T extends Record<string, unknown>>(resource: T): {
  resource: T;
  held: HeldAttachment[];
} {
  const held: HeldAttachment[] = [];
  const content = resource.content;
  if (Array.isArray(content)) {
    for (const item of content) {
      if (isRecord(item) && isRecord(item.attachment)) take(item.attachment, held);
    }
  }
  const forms = resource.presentedForm;
  if (Array.isArray(forms)) {
    for (const form of forms) {
      if (isRecord(form)) take(form, held);
    }
  }
  return { resource, held };
}
