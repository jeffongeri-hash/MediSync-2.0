// FHIR Bulk Data Access $export: kick off, poll, download NDJSON. Loopback is always allowed. A remote host
// is allowed only when it is one of the TRANSFER_* targets with REMOTE=1, and then only through safeFetch.
import { sha256 } from "@/ingest/source-summary";
import type { Db } from "@/db";
import { recordAudit } from "@/audit";
import { remoteAllowHosts } from "@/export/deliver";
import { ingestSource } from "@/ingest/ingest";
import { runMapping } from "@/mapping/run";
import { checkUrl, NetError, safeFetch, type ResolveFn } from "@/security/net";
const DEFAULT_TYPES = [
  "Patient",
  "Condition",
  "MedicationRequest",
  "AllergyIntolerance",
  "Encounter",
  "Observation",
  "Procedure",
  "Immunization",
  "DocumentReference",
  "DiagnosticReport",
];

export class BulkExportError extends Error {}

/** Loopback, or an allowlisted remote HTTPS host. Private addresses are refused even when listed. */
export function assertExportBase(raw: string, allowHosts: readonly string[] = []): URL {
  try {
    return checkUrl(raw, allowHosts).url;
  } catch (err) {
    const msg = err instanceof NetError ? err.message : "not a URL";
    if (msg === "not a URL") throw new BulkExportError("Bulk export URL is not a URL.");
    if (msg === "URL must not include credentials")
      throw new BulkExportError("Bulk export URL must not include credentials.");
    if (msg === "URL must be http or https") throw new BulkExportError("Bulk export URL must be http or https.");
    if (msg === "blocked address") throw new BulkExportError("Bulk export URL must be a loopback test server.");
    throw new BulkExportError("Bulk export URL must be a loopback test server or an allowlisted remote host.");
  }
}

/** @deprecated name kept for callers and tests. Empty allowlist means loopback only. */
export const assertLoopbackBase = (raw: string) => assertExportBase(raw, []);

type Manifest = {
  output?: { type?: string; url?: string }[];
  error?: { type?: string }[];
};

export type BulkFile = { type: string; body: string };

/**
 * Patient/$export against a loopback FHIR base. `fetchFn` is injectable so tests do not need a socket.
 * Polls the Content-Location until the manifest is ready, then downloads each NDJSON file.
 */
async function getChecked(
  url: string,
  headers: Record<string, string>,
  opts: { fetchFn?: typeof fetch; resolve?: ResolveFn; allowHosts: readonly string[] },
): Promise<Response> {
  try {
    return await safeFetch(url, { headers, allowHosts: opts.allowHosts, fetchFn: opts.fetchFn, resolve: opts.resolve });
  } catch (err) {
    throw new BulkExportError(
      err instanceof NetError ? `Bulk export ${err.message}.` : "Bulk export request failed.",
    );
  }
}

export async function fetchBulkExport(
  baseUrl: string,
  opts: {
    fetchFn?: typeof fetch;
    resolve?: ResolveFn;
    allowHosts?: readonly string[];
    types?: string[];
    maxPolls?: number;
    pause?: () => Promise<void>;
  } = {},
): Promise<BulkFile[]> {
  const allowHosts = opts.allowHosts ?? [];
  const base = assertExportBase(baseUrl, allowHosts);
  const types = opts.types ?? DEFAULT_TYPES;
  const root = base.href.replace(/\/+$/, "");
  const kick = new URL(`${root}/Patient/$export`);
  kick.searchParams.set("_type", types.join(","));
  const net = { fetchFn: opts.fetchFn, resolve: opts.resolve, allowHosts };
  const started = await getChecked(kick.href, { accept: "application/fhir+json", prefer: "respond-async" }, net);
  if (started.status !== 202)
    throw new BulkExportError(`Bulk export kickoff returned HTTP ${started.status}.`);
  const location = started.headers.get("content-location");
  if (!location) throw new BulkExportError("Bulk export kickoff did not return Content-Location.");
  const statusUrl = new URL(location, kick);
  assertExportBase(statusUrl.href, allowHosts);
  const maxPolls = opts.maxPolls ?? 10;
  let manifest: Manifest | null = null;
  for (let i = 0; i < maxPolls; i++) {
    if (i > 0 && opts.pause) await opts.pause();
    const poll = await getChecked(statusUrl.href, { accept: "application/json" }, net);
    if (poll.status === 202) continue;
    if (poll.status !== 200)
      throw new BulkExportError(`Bulk export status returned HTTP ${poll.status}.`);
    manifest = (await poll.json()) as Manifest;
    break;
  }
  if (!manifest) throw new BulkExportError("Bulk export did not finish.");
  const files: BulkFile[] = [];
  for (const item of manifest.output ?? []) {
    if (!item.url || !item.type) continue;
    const fileUrl = new URL(item.url, statusUrl);
    assertExportBase(fileUrl.href, allowHosts);
    const res = await getChecked(fileUrl.href, { accept: "application/fhir+ndjson" }, net);
    if (!res.ok) throw new BulkExportError(`Bulk export file returned HTTP ${res.status}.`);
    const body = await res.text();
    files.push({ type: item.type, body });
  }
  if (!files.length) {
    const kinds = (manifest.error ?? []).map((e) => e.type).filter(Boolean);
    throw new BulkExportError(
      kinds.length ? `Bulk export failed (${kinds.join(", ")}).` : "Bulk export returned no files.",
    );
  }
  return files;
}

/** Downloads a loopback $export and ingests each NDJSON file. Audited as a READ with counts only. */
export async function importBulkExport(
  db: Db,
  input: { baseUrl: string; actor: string; fetchFn?: typeof fetch },
): Promise<{ files: number; patientsCreated: number }> {
  const allowHosts = remoteAllowHosts();
  const files = await fetchBulkExport(input.baseUrl, { fetchFn: input.fetchFn, allowHosts });
  const host = assertExportBase(input.baseUrl, allowHosts).hostname;
  const sourceSystem = `bulk-${sha256(input.baseUrl).slice(0, 8)}`;
  const ordered = [...files].sort((a, b) => (a.type === "Patient" ? -1 : b.type === "Patient" ? 1 : 0));
  let patientsCreated = 0;
  let bytes = 0;
  for (const file of ordered) {
    const body = Buffer.from(file.body, "utf8");
    bytes += body.length;
    const outcome = await ingestSource(
      db,
      {
        format: "FHIR_NDJSON",
        sourceSystem,
        filename: `${file.type}.ndjson`,
        bytes: body,
        contentType: "application/fhir+ndjson",
        summary: { origin: "bulk-export", type: file.type },
      },
      input.actor,
    );
    patientsCreated += outcome.patientsCreated;
  }
  await runMapping(db, { actor: input.actor });
  await recordAudit(db, {
    actor: input.actor,
    action: "READ",
    entityType: "BulkExport",
    entityId: sourceSystem,
    source: "bulk-export",
    details: { host, files: files.length, bytes },
  });
  return { files: files.length, patientsCreated };
}
