// Reads the launched patient's record from a SMART FHIR server into one Bundle, the shape ingest already accepts.
// Resources are kept exactly as the server returned them; entries are sorted and carry the server's absolute
// fullUrl, so an unchanged chart yields identical bytes (idempotent ingest) and absolute references resolve.
//
// An interactive launch has to finish while the browser is still on /smart/callback. Searches run a few at a
// time, each query stops after a few pages, and the whole read stops at a time budget. Whatever arrived is returned.
import type { ReadType } from "@/smart/config";
import { isAbortError, withTimeout } from "@/smart/retry";

/** GET relative to the FHIR base (or an absolute URL on it), returning parsed JSON. Throws on HTTP errors. */
export type FhirGet = (url: string) => Promise<unknown>;

export type QueryOutcome = {
  /** Stable label, e.g. "Condition:problem-list-item". No patient ids. */
  label: string;
  resourceType: ReadType;
  ok: boolean;
  count: number;
  pages: number;
  /** OperationOutcome entries the server put in the searchset (search.mode "outcome"). */
  outcomes: number;
  /**
   * Why a query stopped. "http_<status>", "next_link_off_server", "page_limit" (page or medication cap),
   * "time_budget" (chart-read budget), "timeout" (one request), or an error class. Never a response body.
   */
  error?: string;
};

type Resource = { resourceType: string; id?: string; [k: string]: unknown };
type Entry = { fullUrl?: string; resource?: Resource; search?: { mode?: string } };
type SearchBundle = {
  resourceType?: string;
  entry?: Entry[];
  link?: { relation?: string; url?: string }[];
};

export type PatientRecord = {
  bundle: {
    resourceType: "Bundle";
    type: "collection";
    entry: { fullUrl: string; resource: Resource }[];
  };
  bytes: Buffer;
  queries: QueryOutcome[];
};

export class RecordReadError extends Error {
  constructor(
    readonly code: string,
    readonly queries: QueryOutcome[],
  ) {
    super(`Patient record read failed: ${code}`);
  }
}

/** Pages followed for one search during an interactive launch. SMART_CHART_MAX_PAGES overrides it (1–50). */
export const MAX_PAGES = 4;
/** Medication/{id} reads during an interactive launch. SMART_CHART_MAX_MEDICATIONS overrides it (1–200). */
export const MAX_MEDICATION_READS = 25;
/** One FHIR request. SMART_CHART_TIMEOUT_MS overrides it. */
export const REQUEST_TIMEOUT_MS = 8_000;
/** Whole chart read, including the patient read. SMART_CHART_BUDGET_MS overrides it. */
export const CHART_BUDGET_MS = 20_000;
/** patientQueries and Medication reads in flight at once. */
export const READ_CONCURRENCY = 4;

export type ChartReadLimits = {
  maxPages: number;
  maxMedicationReads: number;
  requestTimeoutMs: number;
  budgetMs: number;
  concurrency: number;
};

export type ChartReadOptions = Partial<ChartReadLimits> & { now?: () => number };

const clampInt = (raw: string | undefined, fallback: number, min: number, max: number) => {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

/** Interactive caps. Explicit options on readPatientRecord override these. */
export function chartReadLimits(
  env: Record<string, string | undefined> = process.env,
): ChartReadLimits {
  return {
    maxPages: clampInt(env.SMART_CHART_MAX_PAGES, MAX_PAGES, 1, 50),
    maxMedicationReads: clampInt(env.SMART_CHART_MAX_MEDICATIONS, MAX_MEDICATION_READS, 1, 200),
    requestTimeoutMs: clampInt(env.SMART_CHART_TIMEOUT_MS, REQUEST_TIMEOUT_MS, 100, 30_000),
    budgetMs: clampInt(env.SMART_CHART_BUDGET_MS, CHART_BUDGET_MS, 1_000, 120_000),
    concurrency: clampInt(env.SMART_CHART_CONCURRENCY, READ_CONCURRENCY, 1, 8),
  };
}

/** Searches per type. Conditions are asked for by US Core category, since some servers require one. */
export function patientQueries(
  patientId: string,
): { label: string; resourceType: ReadType; url: string }[] {
  const p = encodeURIComponent(patientId);
  const conditions = ["problem-list-item", "encounter-diagnosis", "health-concern"].map((c) => ({
    label: `Condition:${c}`,
    resourceType: "Condition" as const,
    url: `Condition?patient=${p}&category=${c}`,
  }));
  return [
    ...conditions,
    {
      label: "MedicationRequest",
      resourceType: "MedicationRequest",
      url: `MedicationRequest?patient=${p}`,
    },
    {
      label: "AllergyIntolerance",
      resourceType: "AllergyIntolerance",
      url: `AllergyIntolerance?patient=${p}`,
    },
    { label: "Immunization", resourceType: "Immunization", url: `Immunization?patient=${p}` },
    {
      label: "DocumentReference",
      resourceType: "DocumentReference",
      url: `DocumentReference?patient=${p}`,
    },
    { label: "Encounter", resourceType: "Encounter", url: `Encounter?patient=${p}` },
  ];
}

const errorCode = (e: unknown): string => {
  if ((e as { code?: unknown })?.code === "time_budget") return "time_budget";
  if (isAbortError(e)) return "timeout";
  const status = (e as { status?: unknown })?.status ?? (e as { statusCode?: unknown })?.statusCode;
  if (typeof status === "number") return `http_${status}`;
  return e instanceof Error ? e.name : "unknown_error";
};

/** True when `url` is the FHIR base itself or below it (so the access token may be sent there). */
export function onServer(url: string, iss: string): boolean {
  try {
    const u = new URL(url, `${iss}/`);
    const base = new URL(`${iss}/`);
    return u.origin === base.origin && u.pathname.startsWith(base.pathname);
  } catch {
    return false;
  }
}

type Clock = { now: () => number; started: number; budgetMs: number };

const budgetSpent = (clock: Clock) => clock.now() - clock.started >= clock.budgetMs;

async function search(
  get: FhirGet,
  iss: string,
  q: { label: string; resourceType: ReadType; url: string },
  into: Resource[],
  maxPages: number,
  clock: Clock,
): Promise<QueryOutcome> {
  const out: QueryOutcome = {
    label: q.label,
    resourceType: q.resourceType,
    ok: true,
    count: 0,
    pages: 0,
    outcomes: 0,
  };
  let next: string | undefined = q.url;
  try {
    while (next) {
      if (out.pages >= maxPages) return { ...out, ok: false, error: "page_limit" };
      if (budgetSpent(clock)) return { ...out, ok: false, error: "time_budget" };
      const page = (await get(next)) as SearchBundle;
      out.pages++;
      for (const e of page.entry ?? []) {
        if (!e.resource) continue;
        if (e.search?.mode === "outcome" || e.resource.resourceType === "OperationOutcome")
          out.outcomes++;
        else {
          into.push(e.resource);
          if (e.resource.resourceType === q.resourceType) out.count++;
        }
      }
      next = page.link?.find((l) => l.relation === "next")?.url;
      if (next && !onServer(next, iss)) return { ...out, ok: false, error: "next_link_off_server" };
    }
    return out;
  } catch (e) {
    return { ...out, ok: false, error: errorCode(e) };
  }
}

/** A FHIR id (R4 id datatype) that is not a dot segment, so it is safe to put in a request path. */
export const isFhirId = (id: string) => /^[A-Za-z0-9\-.]{1,64}$/.test(id) && !/^\.+$/.test(id);

/** "Medication/x" ids referenced by MedicationRequests (relative or absolute on this server) that were not returned. */
export function missingMedications(resources: Resource[], iss: string): string[] {
  const have = new Set(resources.filter((r) => r.resourceType === "Medication").map((r) => r.id));
  const ids = new Set<string>();
  for (const r of resources) {
    if (r.resourceType !== "MedicationRequest") continue;
    const ref = (r.medicationReference as { reference?: unknown } | undefined)?.reference;
    if (typeof ref !== "string" || ref.startsWith("#")) continue;
    const rel = ref.startsWith(`${iss}/`) ? ref.slice(iss.length + 1) : ref;
    const id = rel.startsWith("Medication/") ? rel.slice("Medication/".length) : "";
    if (isFhirId(id) && !have.has(id)) ids.add(id);
  }
  return [...ids].sort();
}

/** Assembles the read into a deterministic collection Bundle: one entry per Type/id, sorted, first copy kept. */
export function assembleBundle(resources: Resource[], iss: string): PatientRecord["bundle"] {
  const byKey = new Map<string, Resource>();
  for (const r of resources) {
    if (!r.id) continue;
    const key = `${r.resourceType}/${r.id}`;
    if (!byKey.has(key)) byKey.set(key, r);
  }
  const keys = [...byKey.keys()].sort();
  return {
    resourceType: "Bundle",
    type: "collection",
    entry: keys.map((k) => ({ fullUrl: `${iss}/${k}`, resource: byKey.get(k)! })),
  };
}

/** Runs `fn` on up to `limit` items at once. Results stay in input order. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      out[index] = await fn(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return out;
}

function boundGet(get: FhirGet, clock: Clock, requestTimeoutMs: number): FhirGet {
  return (url) => {
    const elapsed = clock.now() - clock.started;
    if (elapsed >= clock.budgetMs) {
      return Promise.reject(Object.assign(new Error("time_budget"), { code: "time_budget" }));
    }
    const ms = Math.min(requestTimeoutMs, clock.budgetMs - elapsed);
    return withTimeout(
      Promise.resolve().then(() => get(url)),
      ms,
    );
  };
}

/**
 * Reads Patient, then the chart searches (a few at a time), then Medications those requests reference.
 * A failed or capped search is reported and the rest still load. A failed Patient read fails the launch.
 * The returned queries follow patientQueries order, then Medication when any id was missing.
 */
export async function readPatientRecord(
  get: FhirGet,
  iss: string,
  patientId: string,
  options: ChartReadOptions = {},
): Promise<PatientRecord> {
  const limits = { ...chartReadLimits(), ...options };
  const now = options.now ?? Date.now;
  const clock: Clock = { now, started: now(), budgetMs: limits.budgetMs };
  const limited = boundGet(get, clock, limits.requestTimeoutMs);
  const resources: Resource[] = [];
  const queries: QueryOutcome[] = [];

  const patient: QueryOutcome = {
    label: "Patient",
    resourceType: "Patient",
    ok: true,
    count: 0,
    pages: 1,
    outcomes: 0,
  };
  try {
    if (budgetSpent(clock)) throw Object.assign(new Error("time_budget"), { code: "time_budget" });
    const p = (await limited(`Patient/${encodeURIComponent(patientId)}`)) as Resource;
    if (p?.resourceType !== "Patient" || p.id !== patientId) throw new Error("unexpected_resource");
    resources.push(p);
    patient.count = 1;
  } catch (e) {
    patient.ok = false;
    patient.error =
      e instanceof Error && e.message === "unexpected_resource"
        ? "unexpected_resource"
        : errorCode(e);
  }
  queries.push(patient);
  if (!patient.ok) throw new RecordReadError("patient_read_failed", queries);

  const searches = await mapLimit(patientQueries(patientId), limits.concurrency, async (q) => {
    const into: Resource[] = [];
    const outcome = await search(limited, iss, q, into, limits.maxPages, clock);
    return { outcome, into };
  });
  for (const part of searches) {
    queries.push(part.outcome);
    resources.push(...part.into);
  }

  const meds = missingMedications(resources, iss);
  const medication: QueryOutcome = {
    label: "Medication",
    resourceType: "Medication",
    ok: true,
    count: 0,
    pages: 0,
    outcomes: 0,
  };
  const ids = meds.slice(0, limits.maxMedicationReads);
  const found: Resource[] = [];
  if (ids.length) {
    let attempted = 0;
    await mapLimit(ids, limits.concurrency, async (id) => {
      if (budgetSpent(clock)) {
        medication.ok = false;
        medication.error = "time_budget";
        return;
      }
      attempted++;
      try {
        const m = (await limited(`Medication/${encodeURIComponent(id)}`)) as Resource;
        if (m?.resourceType === "Medication" && m.id) found.push(m);
      } catch (e) {
        medication.ok = false;
        medication.error ??= errorCode(e);
      }
    });
    medication.pages = attempted;
    medication.count = found.filter((m) => m.id).length;
    found.sort((a, b) => (a.id ?? "").localeCompare(b.id ?? ""));
    resources.push(...found);
    if (
      meds.length > ids.length &&
      medication.error !== "time_budget" &&
      medication.error !== "timeout"
    ) {
      medication.ok = false;
      medication.error = "page_limit";
    }
    queries.push(medication);
  }

  const bundle = assembleBundle(resources, iss);
  return { bundle, bytes: Buffer.from(JSON.stringify(bundle, null, 2) + "\n", "utf8"), queries };
}
