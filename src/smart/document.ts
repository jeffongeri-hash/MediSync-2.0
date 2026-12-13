// DocumentReference create for a filed outside note.
// Epic Clinical Notes (https://fhir.epic.com/Specifications?api=1046): one text/plain attachment,
// docStatus preliminary, a supported LOINC type, the patient, and an existing encounter.
// Oracle Health (POST /DocumentReference): one attachment, so the original PDF is sent;
// docStatus final, the logged-in Practitioner as the only author, no authenticator,
// LOINC without a Code Set 72 coding, and context.period.end with a time.
import { safeFetch, type ResolveFn } from "@/security/net";

type Json = Record<string, unknown>;

export const NOTE_TYPES = [
  { code: "11506-3", display: "Progress Note" },
  { code: "11488-4", display: "Consultation Note" },
  { code: "34117-2", display: "History and Physical Note" },
  { code: "18842-5", display: "Discharge Summary" },
  { code: "28570-0", display: "Procedure Note" },
  { code: "34111-5", display: "Emergency Department Note" },
  { code: "34746-8", display: "Nurse Note" },
] as const;

export type NoteTypeCode = (typeof NOTE_TYPES)[number]["code"];
export type NoteVendor = "epic" | "oracle" | "plain";

export function noteType(code: string): (typeof NOTE_TYPES)[number] | null {
  return NOTE_TYPES.find((type) => type.code === code) ?? null;
}

/** Epic and any non-Oracle server. Oracle Health hosts use the PDF create rules. */
export function vendorForIss(iss: string): NoteVendor {
  let host = "";
  try {
    host = new URL(iss).hostname.toLowerCase();
  } catch {
    return "plain";
  }
  if (host === "fhir.epic.com" || host.endsWith(".epic.com")) return "epic";
  if (
    host === "cerner.com" ||
    host.endsWith(".cerner.com") ||
    host.endsWith(".oraclecloud.com") ||
    host.endsWith(".oraclehealth.com")
  )
    return "oracle";
  return "plain";
}

/** Relative Practitioner reference from a verified fhirUser. PractitionerRole does not match. */
export function practitionerAuthor(fhirUser: string | null | undefined): string | null {
  if (!fhirUser) return null;
  const match = /(?:^|\/)Practitioner\/([A-Za-z0-9\-.]{1,64})\/?$/.exec(fhirUser);
  return match ? `Practitioner/${match[1]}` : null;
}

/** Granted scope includes a DocumentReference create (SMART v1 .write or v2 .c). */
export function scopeAllowsDocumentWrite(scope: string | null | undefined): boolean {
  if (!scope) return false;
  for (const part of scope.split(/\s+/)) {
    if (
      part === "patient/*.write" ||
      part === "patient/*.*" ||
      part === "user/*.write" ||
      part === "user/*.c" ||
      part === "user/*.crus" ||
      part === "user/*.cruds" ||
      part === "user/*.*"
    )
      return true;
    const match = /^(?:patient|user)\/DocumentReference\.([A-Za-z*]+)$/.exec(part);
    if (!match) continue;
    const perms = match[1]!;
    if (perms === "*" || perms.includes("w") || perms.includes("c")) return true;
  }
  return false;
}

/** Granted scope includes Encounter read or search. */
export function scopeAllowsEncounterRead(scope: string | null | undefined): boolean {
  if (!scope) return false;
  for (const part of scope.split(/\s+/)) {
    if (
      part === "patient/*.read" ||
      part === "patient/*.rs" ||
      part === "patient/*.*" ||
      part === "user/*.read" ||
      part === "user/*.rs" ||
      part === "user/*.r" ||
      part === "user/*.crus" ||
      part === "user/*.cruds" ||
      part === "user/*.*"
    )
      return true;
    const match = /^(?:patient|user)\/Encounter\.([A-Za-z*]+)$/.exec(part);
    if (!match) continue;
    const perms = match[1]!;
    if (perms === "*" || perms.includes("r") || perms.includes("s")) return true;
  }
  return false;
}

const loincType = (code: string) => {
  const type = noteType(code);
  if (!type) return null;
  return {
    coding: [{ system: "http://loinc.org", code: type.code, display: type.display }],
    text: type.display,
  };
};

export function epicClinicalNote(input: {
  patientId: string;
  encounterId: string;
  typeCode: string;
  noteText: string;
  authoredAt: Date;
  authorRef?: string | null;
}): Json | null {
  const type = loincType(input.typeCode);
  if (!type) return null;
  const resource: Json = {
    resourceType: "DocumentReference",
    status: "current",
    docStatus: "preliminary",
    type,
    subject: { reference: `Patient/${input.patientId}` },
    date: input.authoredAt.toISOString(),
    content: [
      {
        attachment: {
          contentType: "text/plain",
          data: Buffer.from(input.noteText, "utf8").toString("base64"),
        },
      },
    ],
    context: { encounter: [{ reference: `Encounter/${input.encounterId}` }] },
  };
  if (input.authorRef) resource.author = [{ reference: input.authorRef }];
  return resource;
}

/** One PDF attachment. Oracle's create operation accepts a single content entry. */
export function oracleClinicalNote(input: {
  patientId: string;
  encounterId: string;
  typeCode: string;
  pdf: Buffer;
  title: string;
  authorRef: string;
  periodEnd: Date;
}): Json | null {
  const type = loincType(input.typeCode);
  if (!type) return null;
  const end = input.periodEnd.toISOString();
  return {
    resourceType: "DocumentReference",
    status: "current",
    docStatus: "final",
    type,
    subject: { reference: `Patient/${input.patientId}` },
    author: [{ reference: input.authorRef }],
    date: end,
    content: [
      {
        attachment: {
          contentType: "application/pdf",
          data: input.pdf.toString("base64"),
          title: input.title,
          creation: end,
        },
      },
    ],
    context: {
      encounter: [{ reference: `Encounter/${input.encounterId}` }],
      period: { end },
    },
  };
}

export type BuiltNote = { resource: Json; docStatus: "preliminary" | "final"; vendor: NoteVendor };

export function buildFiledNote(input: {
  vendor: NoteVendor;
  patientId: string;
  encounterId: string;
  typeCode: string;
  noteText: string;
  pdf: Buffer;
  title: string;
  authorRef: string | null;
  at: Date;
  /** Encounter period end when it already has a time; otherwise the filing instant. */
  periodEnd?: Date | null;
}): { ok: true; note: BuiltNote } | { ok: false; reason: "type" | "author" } {
  if (input.vendor === "oracle") {
    if (!input.authorRef) return { ok: false, reason: "author" };
    const resource = oracleClinicalNote({
      ...input,
      authorRef: input.authorRef,
      periodEnd: input.periodEnd ?? input.at,
    });
    if (!resource) return { ok: false, reason: "type" };
    return { ok: true, note: { resource, docStatus: "final", vendor: "oracle" } };
  }
  const resource = epicClinicalNote({
    patientId: input.patientId,
    encounterId: input.encounterId,
    typeCode: input.typeCode,
    noteText: input.noteText,
    authoredAt: input.at,
    authorRef: input.authorRef,
  });
  if (!resource) return { ok: false, reason: "type" };
  return {
    ok: true,
    note: { resource, docStatus: "preliminary", vendor: input.vendor },
  };
}

export type FileConfirmation = {
  ok: boolean;
  vendor: NoteVendor;
  httpStatus: number | null;
  createdId: string | null;
  readStatus: number | null;
  readBack: boolean;
  docStatus: "preliminary" | "final";
  /** OperationOutcome text, or why the write was not confirmed. No note body. */
  outcome: string | null;
};

export function documentIdFromLocation(location: string | null): string | null {
  if (!location) return null;
  const path = /^https?:/i.test(location)
    ? (() => {
        try {
          return new URL(location).pathname;
        } catch {
          return location;
        }
      })()
    : location;
  const match = /\/DocumentReference\/([^/]+)/.exec(path.startsWith("/") ? path : `/${path}`);
  if (!match || match[1] === "_history") return null;
  return match[1]!;
}

function issueText(issue: { diagnostics?: unknown; details?: { text?: unknown } }): string {
  const diagnostics = typeof issue.diagnostics === "string" ? issue.diagnostics.trim() : "";
  const detail = typeof issue.details?.text === "string" ? issue.details.text.trim() : "";
  return diagnostics || detail;
}

export function outcomeText(body: string, status: number): string {
  const trimmed = body.trim();
  if (!trimmed) return `HTTP ${status}`;
  try {
    const json = JSON.parse(trimmed) as {
      resourceType?: unknown;
      issue?: { diagnostics?: unknown; details?: { text?: unknown } }[];
    };
    if (json.resourceType === "OperationOutcome" && Array.isArray(json.issue)) {
      const parts = json.issue.map(issueText).filter(Boolean);
      if (parts.length) return parts.join("; ").slice(0, 400);
    }
  } catch {
    // not JSON
  }
  return `HTTP ${status}`;
}

type FetchInput = {
  iss: string;
  token: string;
  fetchFn?: typeof fetch;
  resolve?: ResolveFn;
  refresh?: () => Promise<string | null>;
};

async function fhirCall(
  input: FetchInput,
  token: string,
  url: string,
  method: "GET" | "POST",
  body?: string,
): Promise<Response> {
  return safeFetch(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/fhir+json",
      ...(method === "POST"
        ? { "content-type": "application/fhir+json", prefer: "return=minimal" }
        : {}),
    },
    body,
    allowHosts: [new URL(input.iss).hostname],
    trustAllowlist: true,
    fetchFn: input.fetchFn,
    resolve: input.resolve,
    timeoutMs: 30_000,
  });
}

export async function fileClinicalNote(
  input: FetchInput & {
    vendor: NoteVendor;
    resource: Json;
    docStatus: "preliminary" | "final";
    patientId: string;
    typeCode: string;
  },
): Promise<FileConfirmation> {
  const base = input.iss.endsWith("/") ? input.iss : `${input.iss}/`;
  const postUrl = new URL("DocumentReference", base).href;
  const blank = (patch: Partial<FileConfirmation>): FileConfirmation => ({
    ok: false,
    vendor: input.vendor,
    httpStatus: null,
    createdId: null,
    readStatus: null,
    readBack: false,
    docStatus: input.docStatus,
    outcome: null,
    ...patch,
  });
  let token = input.token;
  try {
    let posted = await fhirCall(input, token, postUrl, "POST", JSON.stringify(input.resource));
    if (posted.status === 401 && input.refresh) {
      const next = await input.refresh();
      if (next) {
        token = next;
        posted = await fhirCall(input, token, postUrl, "POST", JSON.stringify(input.resource));
      }
    }
    const location = posted.headers.get("location");
    const createdId = documentIdFromLocation(location);
    if (!posted.ok) {
      const text = await posted.text().catch(() => "");
      return blank({
        httpStatus: posted.status,
        createdId,
        outcome: outcomeText(text, posted.status),
      });
    }
    const readUrl = createdId
      ? new URL(`DocumentReference/${createdId}`, base).href
      : new URL(
          `DocumentReference?patient=${encodeURIComponent(input.patientId)}&type=${encodeURIComponent(`http://loinc.org|${input.typeCode}`)}&_count=20`,
          base,
        ).href;
    const read = await fhirCall(input, token, readUrl, "GET");
    const readBody = await read.text().catch(() => "");
    if (!read.ok) {
      return blank({
        httpStatus: posted.status,
        createdId,
        readStatus: read.status,
        outcome: createdId
          ? `Created, then the read failed: ${outcomeText(readBody, read.status)}`
          : "Created with no Location header, and the search did not succeed.",
      });
    }
    const confirmed = confirmRead(readBody, createdId, input.typeCode, input.docStatus);
    return {
      ok: confirmed.ok,
      vendor: input.vendor,
      httpStatus: posted.status,
      createdId: confirmed.id ?? createdId,
      readStatus: read.status,
      readBack: confirmed.ok,
      docStatus: input.docStatus,
      outcome: confirmed.ok ? null : confirmed.reason,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    return blank({ outcome: message.slice(0, 400) });
  }
}

function confirmRead(
  body: string,
  createdId: string | null,
  typeCode: string,
  docStatus: string,
): { ok: true; id: string | null } | { ok: false; reason: string; id?: string | null } {
  let json: Json;
  try {
    json = JSON.parse(body) as Json;
  } catch {
    return { ok: false, reason: "The read-back was not JSON." };
  }
  if (json.resourceType === "DocumentReference") {
    const id = typeof json.id === "string" ? json.id : createdId;
    if (createdId && id && id !== createdId)
      return { ok: false, reason: "The note read back with a different id.", id };
    return { ok: true, id };
  }
  if (json.resourceType !== "Bundle" || !Array.isArray(json.entry))
    return { ok: false, reason: "The read-back was not a DocumentReference." };
  const matches = json.entry.filter((entry) => {
    const resource = (entry as { resource?: Json }).resource;
    if (!resource || resource.resourceType !== "DocumentReference") return false;
    if (resource.docStatus !== docStatus) return false;
    return codesOf(resource.type).includes(typeCode);
  });
  if (matches.length !== 1)
    return {
      ok: false,
      reason:
        matches.length === 0
          ? "The search did not return the filed note."
          : "The search returned more than one matching note.",
    };
  const id = (matches[0] as { resource?: Json }).resource?.id;
  return { ok: true, id: typeof id === "string" ? id : null };
}

function codesOf(type: unknown): string[] {
  if (!type || typeof type !== "object") return [];
  const coding = (type as { coding?: unknown }).coding;
  if (!Array.isArray(coding)) return [];
  return coding
    .map((item) => (item && typeof item === "object" ? (item as { code?: unknown }).code : null))
    .filter((code): code is string => typeof code === "string");
}

export type EncounterChoice = { id: string; label: string; periodEnd: string | null };

export function encounterChoices(bundle: unknown): EncounterChoice[] {
  const entries = (bundle as { entry?: unknown }).entry;
  if (!Array.isArray(entries)) return [];
  const choices: EncounterChoice[] = [];
  for (const entry of entries) {
    const resource = (entry as { resource?: Json }).resource;
    if (!resource || resource.resourceType !== "Encounter" || typeof resource.id !== "string")
      continue;
    if (!/^[A-Za-z0-9\-.]{1,64}$/.test(resource.id)) continue;
    choices.push({
      id: resource.id,
      label: encounterLabel(resource),
      periodEnd: periodEnd(resource),
    });
  }
  return choices;
}

function periodEnd(resource: Json): string | null {
  const period = resource.period;
  if (!period || typeof period !== "object") return null;
  const end = (period as { end?: unknown }).end;
  return typeof end === "string" && end.includes("T") ? end : null;
}

function conceptText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const text = (value as { text?: unknown }).text;
  if (typeof text === "string" && text.trim()) return text.trim();
  const coding = (value as { coding?: { display?: unknown }[] }).coding;
  const display = coding?.find((item) => typeof item?.display === "string")?.display;
  return typeof display === "string" ? display : "";
}

function encounterLabel(resource: Json): string {
  const type = Array.isArray(resource.type)
    ? conceptText(resource.type[0])
    : conceptText(resource.type);
  const period = resource.period as { start?: unknown } | undefined;
  const start = typeof period?.start === "string" ? period.start.slice(0, 10) : "";
  const id = String(resource.id);
  return [start, type, id].filter(Boolean).join(" · ").slice(0, 140);
}

export async function searchEncounters(
  input: FetchInput & { patientId: string },
): Promise<EncounterChoice[]> {
  const base = input.iss.endsWith("/") ? input.iss : `${input.iss}/`;
  const url = new URL(`Encounter?patient=${encodeURIComponent(input.patientId)}&_count=30`, base)
    .href;
  const res = await fhirCall(input, input.token, url, "GET");
  if (!res.ok) return [];
  const json = (await res.json().catch(() => null)) as unknown;
  return encounterChoices(json);
}
