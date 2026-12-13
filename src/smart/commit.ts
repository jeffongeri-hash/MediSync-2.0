// Sends accepted reconcile lines to the launching EHR. Each line keeps its HTTP status, Location, and
// OperationOutcome text. A missing token or a refused write leaves that line in the export package.
import type { CapabilitySummary } from "@/smart/capability";
import { onServer } from "@/smart/fetch";
import { logRejectedWrite, redactSecrets } from "@/log";
import { safeFetch, type ResolveFn } from "@/security/net";
import {
  buildWritePackage,
  ifMatchHeader,
  mergeForUpdate,
  oracleAllergyUpdate,
  sanitizeCodings,
  type WriteItem,
} from "@/smart/writeback";

type Json = Record<string, unknown>;

export type WriteEntry = {
  request: { method: "POST" | "PUT"; url: string };
  resource: Json;
  /** Reconciliation line, so a later commit does not send it again. */
  itemId?: string | null;
  /** versionId from the target chart, used when a fresh GET does not return an ETag. */
  versionId?: string | null;
};

export type WriteOutcome = {
  method: string;
  resourceType: string;
  url: string;
  status: number | null;
  location: string | null;
  createdId: string | null;
  ok: boolean;
  itemId?: string | null;
  /** OperationOutcome diagnostics, or why the request was not sent. No tokens. */
  error: string | null;
  /** Outbound resource on a 4xx, with tokens removed. */
  payload?: string | null;
  /** Response body on a 4xx, with tokens removed. */
  response?: string | null;
};

export type WriteReport = { sent: number; queued: number; results: WriteOutcome[] };

const typeOf = (resource: Json) => (typeof resource.resourceType === "string" ? resource.resourceType : "Resource");

function hasReference(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Json).reference === "string" &&
    (value as Json).reference !== ""
  );
}

function createdId(location: string | null): string | null {
  if (!location) return null;
  try {
    const path = new URL(location, "https://placeholder.invalid").pathname;
    const parts = path.split("/").filter(Boolean);
    const id = parts.at(-1);
    return id && id !== "_history" ? id : null;
  } catch {
    return null;
  }
}

function issueText(issue: {
  diagnostics?: unknown;
  code?: unknown;
  details?: { text?: unknown; coding?: { display?: unknown }[] };
  expression?: unknown;
}): string {
  const diagnostics = typeof issue.diagnostics === "string" ? issue.diagnostics.trim() : "";
  const detailText = typeof issue.details?.text === "string" ? issue.details.text.trim() : "";
  const coding = Array.isArray(issue.details?.coding)
    ? issue.details.coding
        .map((item) => (typeof item?.display === "string" ? item.display.trim() : ""))
        .filter(Boolean)
        .join("; ")
    : "";
  const expression = Array.isArray(issue.expression)
    ? issue.expression.filter((item): item is string => typeof item === "string" && item.trim().length > 0).join(", ")
    : "";
  const generic = (value: string) => /^(invalid request|bad request|error|invalid)$/i.test(value);
  const primary =
    [diagnostics, coding, detailText].find((value) => value && !generic(value)) || diagnostics || coding || detailText;
  return [primary, expression && expression !== primary ? expression : ""].filter(Boolean).join(" — ");
}

function outcomeText(body: string, status: number): string {
  const trimmed = body.trim();
  if (!trimmed) return `HTTP ${status}`;
  try {
    const json = JSON.parse(trimmed) as {
      message?: unknown;
      resourceType?: unknown;
      issue?: {
        diagnostics?: unknown;
        code?: unknown;
        details?: { text?: unknown; coding?: { display?: unknown }[] };
        expression?: unknown;
      }[];
    };
    if (json.resourceType === "OperationOutcome" && Array.isArray(json.issue)) {
        const parts = json.issue.map(issueText).filter(Boolean);
      if (parts.length) return parts.join("; ").slice(0, 400);
    }
    if (typeof json.message === "string" && json.message.trim()) return json.message.trim().slice(0, 400);
  } catch {
    // not JSON
  }
  return `HTTP ${status}`;
}

async function describeResponse(
  res: Response,
): Promise<{ location: string | null; error: string | null; raw: string | null }> {
  const location = res.headers.get("location");
  if (res.ok) return { location, error: null, raw: null };
  const text = await res.text().catch(() => "");
  return { location, error: outcomeText(text, res.status), raw: text };
}

function outcome(entry: WriteEntry, patch: Partial<WriteOutcome>): WriteOutcome {
  return {
    method: entry.request.method,
    resourceType: typeOf(entry.resource),
    url: entry.request.url,
    itemId: entry.itemId ?? null,
    status: null,
    location: null,
    createdId: null,
    ok: false,
    error: null,
    ...patch,
  };
}

export async function postAcceptedWrites(input: {
  iss: string;
  token: string | null;
  entries: WriteEntry[];
  fetchFn?: typeof fetch;
  resolve?: ResolveFn;
  /** Called once after a 401, to exchange a refresh token. */
  refresh?: () => Promise<string | null>;
}): Promise<WriteReport> {
  const results: WriteOutcome[] = [];
  if (!input.token || input.entries.length === 0) {
    for (const entry of input.entries) {
      results.push(outcome(entry, { error: input.token ? "nothing to send" : "no write token" }));
    }
    return { sent: 0, queued: input.entries.length, results };
  }
  const host = new URL(input.iss).hostname;
  let token = input.token;
  let refreshed = false;
  const base = input.iss.endsWith("/") ? input.iss : `${input.iss}/`;
  for (const entry of input.entries) {
    const url = new URL(entry.request.url, base).href;
    if (!onServer(url, input.iss)) {
      results.push(outcome(entry, { error: "url is not on the launching server" }));
      continue;
    }
    if (
      entry.request.method === "POST" &&
      entry.resource.resourceType === "MedicationRequest" &&
      !hasReference(entry.resource.encounter)
    ) {
      results.push(
        outcome(entry, {
          error:
            "Oracle requires Encounter/{id} on a medication. This launch has no encounter, and no encounter was read for this patient.",
        }),
      );
      continue;
    }
    try {
      const prepared = await prepare(entry, url, token, host, input);
      const headers: Record<string, string> = {
        authorization: `Bearer ${token}`,
        "content-type": "application/fhir+json",
        accept: "application/fhir+json",
      };
      if (prepared.ifMatch) headers["if-match"] = prepared.ifMatch;
      let res = await safeFetch(url, {
        method: entry.request.method,
        headers,
        body: JSON.stringify(prepared.resource),
        allowHosts: [host],
        trustAllowlist: true,
        fetchFn: input.fetchFn,
        resolve: input.resolve,
      });
      if (res.status === 401 && !refreshed && input.refresh) {
        refreshed = true;
        const next = await input.refresh();
        if (next) {
          token = next;
          headers.authorization = `Bearer ${token}`;
          res = await safeFetch(url, {
            method: entry.request.method,
            headers,
            body: JSON.stringify(prepared.resource),
            allowHosts: [host],
            trustAllowlist: true,
            fetchFn: input.fetchFn,
            resolve: input.resolve,
          });
        }
      }
      const described = await describeResponse(res);
      const rejected = res.status >= 400 && res.status < 500;
      const payload = rejected ? redactSecrets(JSON.stringify(prepared.resource)) : null;
      const response = rejected && described.raw ? redactSecrets(described.raw) : null;
      if (rejected && payload) {
        logRejectedWrite({
          status: res.status,
          method: entry.request.method,
          resourceType: typeOf(prepared.resource),
          payload,
          response: response ?? "",
        });
      }
      results.push(
        outcome(entry, {
          status: res.status,
          location: described.location,
          createdId: createdId(described.location),
          ok: res.ok,
          error: described.error,
          payload,
          response,
        }),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "request failed";
      results.push(outcome(entry, { error: message.slice(0, 400) }));
    }
  }
  const sent = results.filter((r) => r.ok).length;
  return { sent, queued: results.length - sent, results };
}

async function prepare(
  entry: WriteEntry,
  url: string,
  token: string,
  host: string,
  input: { fetchFn?: typeof fetch; resolve?: ResolveFn },
): Promise<{ resource: Json; ifMatch: string | null }> {
  if (entry.request.method !== "PUT") return { resource: entry.resource, ifMatch: null };
  const id = entry.request.url.split("/").filter(Boolean).at(-1) ?? null;
  let resource = entry.resource;
  let version = entry.versionId ?? null;
  let etag: string | null = null;
  try {
    const got = await safeFetch(url, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/fhir+json" },
      allowHosts: [host],
      trustAllowlist: true,
      fetchFn: input.fetchFn,
      resolve: input.resolve,
    });
    if (got.ok) {
      etag = got.headers.get("etag");
      const live = (await got.json().catch(() => null)) as Json | null;
      if (live && typeof live === "object") {
        const meta = live.meta as Json | undefined;
        if (typeof meta?.versionId === "string") version = meta.versionId;
        const oracle = host === "cerner.com" || host.endsWith(".cerner.com");
        resource =
          oracle && (live.resourceType === "AllergyIntolerance" || entry.resource.resourceType === "AllergyIntolerance")
            ? oracleAllergyUpdate(live, entry.resource)
            : sanitizeCodings(mergeForUpdate(live, entry.resource));
        if (id) resource.id = id;
      }
    }
  } catch {
    // The PUT still goes out with the stored versionId when the GET does not return.
  }
  return { resource, ifMatch: ifMatchHeader(etag, version) };
}

export function writesFor(input: {
  runId: string;
  items: WriteItem[];
  capability: CapabilitySummary | null;
  fhirPatientId: string;
  now: Date;
  encounter?: string | null;
  practitioner?: string | null;
}): WriteEntry[] {
  const pkg = buildWritePackage(input);
  const itemIds = pkg.candidates.filter((c) => c.path === "fhir").map((c) => c.itemId);
  return pkg.bundle.entry.map((entry, index) => {
    const id = entry.request.method === "PUT" ? entry.request.url.split("/")[1] : undefined;
    const versionId = input.items.find((item) => item.current?.fhirId === id)?.current?.versionId ?? null;
    return { ...entry, itemId: itemIds[index] ?? null, versionId };
  });
}

/** Audit scalars for one commit. A 4xx keeps the outbound resource and the response body. */
export function commitAuditDetails(
  result: WriteReport,
  extra: { hasToken: boolean; written: string },
): Record<string, string | number | boolean | null> {
  const details: Record<string, string | number | boolean | null> = {
    sent: result.sent,
    queued: result.queued,
    hasToken: extra.hasToken,
    written: extra.written,
    results: result.results
      .map((r) =>
        [
          r.method,
          r.resourceType,
          r.ok ? `HTTP ${r.status ?? ""}` : `not written${r.status ? ` HTTP ${r.status}` : ""}`,
          r.createdId ? `id ${r.createdId}` : "",
          r.error ?? "",
        ]
          .filter(Boolean)
          .join(" "),
      )
      .join(" | ")
      .slice(0, 2000),
  };
  const payload = result.results
    .map((r) => r.payload)
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .join("\n");
  const response = result.results
    .map((r) => r.response)
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .join("\n");
  if (payload) details.payload = payload.slice(0, 12000);
  if (response) details.response = response.slice(0, 12000);
  return details;
}

/** Item ids already stored on commit audit rows (`details.written`, comma-separated). */
export function writtenItemIds(details: readonly unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const row of details) {
    const written =
      row && typeof row === "object" && "written" in row ? (row as { written?: unknown }).written : null;
    if (typeof written !== "string") continue;
    for (const id of written.split(",")) if (id) ids.add(id);
  }
  return ids;
}
