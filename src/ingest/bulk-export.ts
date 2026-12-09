// FHIR Bulk Data Access $export: kick off, poll, download NDJSON. The base URL has to be a loopback test
// server. A remote host is refused here; an allowlisted remote pull is not built yet (docs/NOTES.md).
import { sha256 } from "@/ingest/source-summary";
import type { Db } from "@/db";
import { recordAudit } from "@/audit";
import { ingestSource } from "@/ingest/ingest";
import { runMapping } from "@/mapping/run";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);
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

export function assertLoopbackBase(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BulkExportError("Bulk export URL is not a URL.");
  }
  if (url.username || url.password) throw new BulkExportError("Bulk export URL must not include credentials.");
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new BulkExportError("Bulk export URL must be http or https.");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!LOOPBACK.has(host))
    throw new BulkExportError("Bulk export URL must be a loopback test server.");
  return url;
}

type Manifest = {
  output?: { type?: string; url?: string }[];
  error?: { type?: string }[];
};

export type BulkFile = { type: string; body: string };

/**
 * Patient/$export against a loopback FHIR base. `fetchFn` is injectable so tests do not need a socket.
 * Polls the Content-Location until the manifest is ready, then downloads each NDJSON file.
 */
export async function fetchBulkExport(
  baseUrl: string,
  opts: {
    fetchFn?: typeof fetch;
    types?: string[];
    maxPolls?: number;
    pause?: () => Promise<void>;
  } = {},
): Promise<BulkFile[]> {
  const base = assertLoopbackBase(baseUrl);
  const fetchFn = opts.fetchFn ?? fetch;
  const types = opts.types ?? DEFAULT_TYPES;
  const root = base.href.replace(/\/+$/, "");
  const kick = new URL(`${root}/Patient/$export`);
  kick.searchParams.set("_type", types.join(","));
  const started = await fetchFn(kick, {
    headers: { accept: "application/fhir+json", prefer: "respond-async" },
    redirect: "error",
  });
  if (started.status !== 202)
    throw new BulkExportError(`Bulk export kickoff returned HTTP ${started.status}.`);
  const location = started.headers.get("content-location");
  if (!location) throw new BulkExportError("Bulk export kickoff did not return Content-Location.");
  const statusUrl = new URL(location, kick);
  assertLoopbackBase(statusUrl.href);
  const maxPolls = opts.maxPolls ?? 10;
  let manifest: Manifest | null = null;
  for (let i = 0; i < maxPolls; i++) {
    if (i > 0 && opts.pause) await opts.pause();
    const poll = await fetchFn(statusUrl, {
      headers: { accept: "application/json" },
      redirect: "error",
    });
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
    assertLoopbackBase(fileUrl.href);
    const res = await fetchFn(fileUrl, { redirect: "error" });
    if (!res.ok) throw new BulkExportError(`Bulk export file returned HTTP ${res.status}.`);
    const body = await res.text();
    if (Buffer.byteLength(body) > 8 * 1024 * 1024)
      throw new BulkExportError("Bulk export file is larger than 8 MB.");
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
  const files = await fetchBulkExport(input.baseUrl, { fetchFn: input.fetchFn });
  const host = assertLoopbackBase(input.baseUrl).hostname;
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
