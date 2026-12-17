// OpenMRS 3 receiving target (reference application 3.4.0, Platform 2.x, FHIR2 + REST). The approved US Core
// bundle is written resource by resource. Reference uuids are looked up when the endpoint exists and otherwise
// fall back to the reference-application ids verified against a live instance. Outcomes carry status codes only.
// Chart text is sent to OpenMRS and is never logged or copied into an error.
import { countPhrase, documentSummary, readableList } from "@/export/chart-note";
import type { Delivery, DeliveryOutcome, TransferTarget } from "@/export/deliver";
import { isBasicAuth, type BasicAuth } from "@/export/oauth";
import { SYSTEM, normalizeSystem } from "@/mapping/systems";
import { demoBlocksOutsideHost } from "@/security/demo";
import type { ResolveFn } from "@/security/net";
import { NetError, safeFetch } from "@/security/net";

type Json = Record<string, unknown>;

const DAY = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}:\d{2}))?/;
const ID = /^[A-Za-z0-9._-]{1,64}$/;

/** Reference-application 3.4.0 ids. Used when a lookup is empty. CIEL ids are 36 characters, unpunctuated. */
export const OPENMRS_FALLBACK = {
  location: "44c3efb0-2583-4c80-a79e-1f756a03c0a1",
  idSource: "8549f706-7e85-4c1d-9424-217d50a2988b",
  idType: "05a29f94-c0ed-11e2-94be-8c13b969e334",
  visitType: "7b0f5697-27e3-40c4-8bae-f4049abfb4ed",
  encounterType: "d7151f82-c1f3-4152-a605-2f9ea7414a79",
  provider: "2d470c7b-16e0-4cce-944e-549d7cec974f",
  encounterRole: "240b26f9-dd88-4172-823d-4a8bfeb7841f",
  noteConcept: "162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  careSetting: "6f0c9a92-6f24-11e3-af88-005056821db0",
  tablet: "1513AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  otherAllergen: "5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  mild: "1498AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  moderate: "1499AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  severe: "1500AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  reaction: "1067AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
} as const;

type Refs = { [K in keyof typeof OPENMRS_FALLBACK]: string };

const clip = (value: string, max: number) => {
  const t = value.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max);
};
const norm = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

function asObjects(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter((x): x is Json => !!x && typeof x === "object") : [];
}

function idOf(value: unknown): string | null {
  if (typeof value === "string" && ID.test(value)) return value;
  return null;
}

function conceptTitle(cc: unknown): string {
  if (!cc || typeof cc !== "object") return "";
  const o = cc as Json;
  if (typeof o.text === "string" && o.text.trim()) return clip(o.text, 255);
  for (const c of asObjects(o.coding)) {
    if (typeof c.display === "string" && c.display.trim()) return clip(c.display, 255);
  }
  return "";
}

function coded(cc: unknown, system: string): { code: string; display?: string } | null {
  for (const c of asObjects((cc as Json | undefined)?.coding)) {
    if (typeof c.system !== "string" || typeof c.code !== "string" || !c.code) continue;
    if (normalizeSystem(c.system) !== system) continue;
    return { code: c.code, ...(typeof c.display === "string" ? { display: c.display } : {}) };
  }
  return null;
}

const snomedOf = (cc: unknown) => coded(cc, SYSTEM.SNOMED);
const icdOf = (cc: unknown) => coded(cc, SYSTEM.ICD10CM);

const CONDITION_TAG = /\s*\((?:finding|disorder|situation|cms\/hcc)\)/gi;

/** Drop Synthea semantic tags so "Anaemia (finding)" can match a concept named "Anaemia". */
export function cleanConditionName(raw: string): string {
  return raw.replace(CONDITION_TAG, " ").replace(/\s+/g, " ").trim();
}

const NAME_CLASS = new Set(["diagnosis", "finding", "symptom"]);

const CONCEPT_DATATYPE_NA = "8d4a4c94-c2cc-11de-8d13-0010c6dffd0f";
const CONCEPT_CLASS_DIAGNOSIS = "8d4918b0-c2cc-11de-8d13-0010c6dffd0f";
const CONCEPT_MAP_SAME_AS = "35543629-7d8c-11e1-909d-c80aa9edcf4e";

function statusCode(resource: Json, field: "clinicalStatus" | "verificationStatus"): string {
  const code = asObjects((resource[field] as Json | undefined)?.coding).find(
    (c) => typeof c.code === "string",
  )?.code;
  return typeof code === "string" ? code : "";
}

/** OpenMRS REST condition clinical status. Resolved stays INACTIVE, not an active problem. */
function openMrsClinical(resource: Json): "ACTIVE" | "INACTIVE" {
  const code = statusCode(resource, "clinicalStatus");
  if (code === "inactive" || code === "remission" || code === "resolved") return "INACTIVE";
  return "ACTIVE";
}

function openMrsVerification(resource: Json): "CONFIRMED" | "PROVISIONAL" {
  const code = statusCode(resource, "verificationStatus");
  if (code === "provisional" || code === "unconfirmed" || code === "differential")
    return "PROVISIONAL";
  return "CONFIRMED";
}

function enteredInError(resource: Json): boolean {
  if (resource.status === "entered-in-error") return true;
  for (const field of ["verificationStatus", "clinicalStatus"]) {
    if (
      asObjects((resource[field] as Json | undefined)?.coding).some(
        (c) => c.code === "entered-in-error",
      )
    )
      return true;
  }
  return false;
}

function officialName(resource: Json): { family: string; given: string[] } | null {
  const names = asObjects(resource.name);
  const official = names.find((n) => n.use === "official") ?? names[0];
  if (!official || typeof official.family !== "string" || !official.family.trim()) return null;
  const given = Array.isArray(official.given)
    ? official.given.filter((g): g is string => typeof g === "string" && g.trim().length > 0)
    : [];
  if (!given.length) return null;
  return { family: official.family.trim(), given: given.map((g) => g.trim()) };
}

function fullDay(value: string | undefined): string | null {
  return DAY.exec(value ?? "")?.[1] ?? null;
}

/** OpenMRS wants `YYYY-MM-DDTHH:mm:ss.000+0000`, not a trailing Z. */
export function openMrsInstant(value: string | undefined, fallbackDay: string): string {
  const m = DAY.exec(value ?? "");
  if (!m?.[1]) return `${fallbackDay}T00:00:00.000+0000`;
  return `${m[1]}T${m[2] ?? "00:00:00"}.000+0000`;
}

function sourceLabelOf(resources: readonly Json[]): string {
  const labels = new Set<string>();
  for (const resource of resources) {
    if (resource.resourceType !== "Provenance") continue;
    for (const agent of asObjects(resource.agent)) {
      const who = agent.who;
      const display = who && typeof who === "object" ? (who as Json).display : undefined;
      if (typeof display !== "string") continue;
      const m = /^Source system: (.+)$/.exec(display.trim());
      if (m?.[1]) labels.add(clip(m[1], 80));
    }
  }
  return labels.size ? [...labels].sort().join(", ") : "an outside EHR";
}

function resultsOf(json: unknown): Json[] {
  if (!json || typeof json !== "object") return [];
  const results = (json as Json).results;
  return Array.isArray(results)
    ? results.filter((x): x is Json => !!x && typeof x === "object")
    : [];
}

function bundleResources(json: unknown): Json[] {
  if (!json || typeof json !== "object") return [];
  const o = json as Json;
  if (o.resourceType === "Bundle")
    return asObjects(o.entry)
      .map((e) => e.resource)
      .filter((r): r is Json => !!r && typeof r === "object");
  return typeof o.resourceType === "string" ? [o] : [];
}

function byName(rows: readonly Json[], name: string): string | null {
  const want = norm(name);
  const hit = rows.find((r) => norm(String(r.name ?? r.display ?? "")) === want);
  return hit ? idOf(hit.uuid) : null;
}

function uuidIn(value: string): string | null {
  const dashed = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/.exec(
    value,
  );
  if (dashed) return dashed[0];
  const ciel = /\b[0-9A-Z]{36}\b/.exec(value);
  return ciel?.[0] ?? null;
}

function settingUuid(rows: readonly Json[], properties: readonly string[]): string | null {
  for (const row of rows) {
    if (typeof row.property !== "string" || !properties.includes(row.property)) continue;
    if (typeof row.value !== "string") continue;
    const id = uuidIn(row.value);
    if (id) return id;
  }
  return null;
}

function allergenType(resource: Json): "DRUG" | "FOOD" | "ENVIRONMENT" {
  const category = Array.isArray(resource.category) ? resource.category : [];
  if (category.includes("medication")) return "DRUG";
  if (category.includes("food")) return "FOOD";
  return "ENVIRONMENT";
}

function severityId(resource: Json, refs: Refs): string {
  const reaction = asObjects(resource.reaction)[0];
  const severity = reaction?.severity;
  if (severity === "severe" || resource.criticality === "high") return refs.severe;
  if (severity === "moderate") return refs.moderate;
  return refs.mild;
}

function manifestation(resource: Json): string {
  const reaction = asObjects(resource.reaction)[0];
  const first = asObjects(reaction?.manifestation)[0];
  return first ? conceptTitle(first) : "";
}

const DOSE_FORM = new Set([
  "po",
  "oral",
  "tabs",
  "tab",
  "tablet",
  "tablets",
  "caps",
  "cap",
  "capsule",
  "capsules",
  "er",
  "sr",
  "xr",
  "xl",
  "dr",
  "ir",
  "cr",
  "cd",
  "la",
  "sa",
  "odt",
  "soln",
  "solution",
  "susp",
  "suspension",
  "inj",
  "injection",
  "cream",
  "oint",
  "ointment",
  "patch",
  "supp",
  "suppository",
  "chew",
  "chewable",
  "lozenge",
  "spray",
  "drops",
  "drop",
  "gel",
  "lotion",
  "powder",
  "syrup",
  "elixir",
  "iv",
  "im",
  "sq",
  "sc",
  "sl",
  "pr",
  "topical",
  "ophth",
  "otic",
  "hfa",
  "aer",
  "aerosol",
]);

export type MedLabel = { generic: string; amount: string; unit: string };

function normUnit(raw: string): string {
  const u = raw.toLowerCase().replace(/μ/g, "u").replace(/µ/g, "u").replace(/\./g, "");
  if (/^(mcg|ug|micrograms?)$/.test(u)) return "mcg";
  if (u === "mg" || /^milligrams?$/.test(u)) return "mg";
  if (u === "g" || /^grams?$/.test(u)) return "g";
  if (u === "ml" || /^milliliters?$/.test(u)) return "ml";
  if (/^units?$/.test(u)) return "unit";
  return u;
}

function normAmount(raw: string): string {
  const compact = raw.replace(/\s+/g, "");
  if (compact.includes("-")) return compact.split("-").map(normAmount).join("-");
  const n = Number(compact);
  if (!Number.isFinite(n)) return compact;
  return Number.isInteger(n) ? String(n) : String(n);
}

/**
 * Epic titles look like "levothyroxine (SYNTHROID) 75 MCG PO TABS". The brand and dose form are dropped,
 * and MCG is the same unit as microgram(s), so what remains can be compared with "Levothyroxine 75 micrograms".
 */
export function parseMedLabel(raw: string): MedLabel | null {
  const tokens = raw
    .replace(/\([^)]*\)/g, " ")
    .split(/[\s,/]+/)
    .map((t) => t.replace(/[.;:]+$/g, ""))
    .filter((t) => t && !DOSE_FORM.has(t.toLowerCase()));
  const at = tokens.findIndex((t) => /^\d/.test(t));
  if (at <= 0) return null;
  const generic = tokens.slice(0, at).join(" ").toLowerCase();
  const m = /^(\d+(?:\.\d+)?(?:\s*-\s*\d+(?:\.\d+)?)?)\s*([A-Za-zμµ]+)/.exec(
    tokens.slice(at).join(" "),
  );
  if (!generic || !m?.[1] || !m[2]) return null;
  return { generic, amount: normAmount(m[1]), unit: normUnit(m[2]) };
}

export function sameMed(a: MedLabel, b: MedLabel): boolean {
  return a.generic === b.generic && a.amount === b.amount && a.unit === b.unit;
}

function medTitle(resource: Json, byUrl: ReadonlyMap<string, Json>): string {
  const coded = conceptTitle(resource.medicationCodeableConcept);
  if (coded) return coded;
  const ref = resource.medicationReference;
  if (!ref || typeof ref !== "object") return "";
  const pointer = (ref as Json).reference;
  if (typeof pointer === "string") {
    const fromBundle = conceptTitle(byUrl.get(pointer)?.code);
    if (fromBundle) return fromBundle;
  }
  const display = (ref as Json).display;
  return typeof display === "string" && display.trim() ? clip(display, 255) : "";
}

function sigOf(resource: Json): string {
  const text = asObjects(resource.dosageInstruction)[0]?.text;
  return clip(
    typeof text === "string" && text.trim()
      ? text
      : "Transferred medication. Confirm the sig before dispensing.",
    255,
  );
}

type MedPlan =
  | { kind: "noted"; resourceType: string; title: string }
  | { kind: "inactive"; resourceType: string; title: string }
  | { kind: "order"; resourceType: string; title: string; drug: string; sig: string };

function noteText(input: {
  source: string;
  counts: Record<string, number>;
  noted: string[];
  inactive: string[];
  documents: string[];
  immunizations: string[];
}): string {
  const n = (type: string) => input.counts[type] ?? 0;
  const parts = [
    `Records transferred from ${input.source}.`,
    `Counts: ${countPhrase(n("Condition"), "problem", "problems")}, ${countPhrase(n("AllergyIntolerance"), "allergy", "allergies")}, ${countPhrase(n("MedicationRequest") + n("MedicationStatement"), "medication", "medications")}, ${countPhrase(n("Immunization"), "immunization", "immunizations")}, ${countPhrase(n("Observation"), "observation", "observations")}.`,
    input.noted.length
      ? `Medications listed here and not ordered because no drug matched: ${readableList(input.noted)}.`
      : "Every active medication matched a drug or was already ordered.",
    input.inactive.length
      ? `Inactive medications were not ordered: ${readableList(input.inactive)}.`
      : "",
    documentSummary(input.documents),
    input.immunizations.length
      ? `Immunizations were not written as rows: ${readableList(input.immunizations.slice(0, 30))}.`
      : "",
  ];
  return clip(parts.filter(Boolean).join(" "), 4000);
}

function documentLabels(resources: readonly Json[]): string[] {
  const out: string[] = [];
  for (const resource of resources) {
    if (resource.resourceType !== "DocumentReference" || enteredInError(resource)) continue;
    const type = conceptTitle(resource.type);
    const attachment = asObjects(resource.content)
      .map((content) => content.attachment)
      .find((att) => att && typeof att === "object" && typeof (att as Json).title === "string");
    const title =
      attachment && typeof attachment === "object" && typeof (attachment as Json).title === "string"
        ? clip((attachment as Json).title as string, 120)
        : "";
    out.push(type || title || "Document");
  }
  return out;
}

/**
 * Writes one approved bundle into OpenMRS. Re-sending matches the patient on family, given, and birth date,
 * conditions on non-coded text or concept uuid, allergies on allergen text, and orders on drug. A medication with no exact
 * drug match is written into the visit note and reported as noted, not ordered. Each send adds one visit.
 */
export async function deliverOpenMrs(
  target: TransferTarget,
  bundleText: string,
  {
    fetchFn = fetch,
    timeoutMs = 30_000,
    resolve,
    env = process.env,
    now = new Date(),
  }: {
    fetchFn?: typeof fetch;
    timeoutMs?: number;
    resolve?: ResolveFn;
    env?: Record<string, string | undefined>;
    now?: Date;
  } = {},
): Promise<Delivery> {
  const outcomes: DeliveryOutcome[] = [];
  const created: Record<string, number> = {};
  const blank = (error: string, targetPatientId: string | null = null): Delivery => ({
    httpStatus: null,
    created,
    targetPatientId,
    error,
    outcomes,
  });
  const finish = (targetPatientId: string | null, fatal?: string): Delivery => {
    const failed = outcomes.filter((o) => o.result === "failed");
    const error =
      fatal ?? (failed.length ? `${target.name}: ${failed.length} resources failed` : null);
    const httpStatus = failed.some((f) => f.httpStatus !== null)
      ? (failed.find((f) => f.httpStatus !== null)?.httpStatus ?? null)
      : error
        ? null
        : outcomes.some((o) => o.result === "created")
          ? 201
          : outcomes.length
            ? 200
            : null;
    return { httpStatus, created, targetPatientId, error, outcomes };
  };
  const push = (
    resourceType: string,
    api: string,
    result: DeliveryOutcome["result"],
    httpStatus: number | null,
    count: boolean,
    note?: DeliveryOutcome["note"],
  ) => {
    outcomes.push({ resourceType, api, result, httpStatus, ...(note ? { note } : {}) });
    if (count && result === "created") created[resourceType] = (created[resourceType] ?? 0) + 1;
  };

  if (demoBlocksOutsideHost(target.url, env))
    return blank("demo mode does not send to outside hosts");
  if (!target.auth || !isBasicAuth(target.auth))
    return blank(`${target.name}: authorization is not configured`);
  let bundle: Json;
  try {
    bundle = JSON.parse(bundleText) as Json;
  } catch {
    return blank(`${target.name}: bundle is not JSON`);
  }
  if (bundle.resourceType !== "Bundle" || !Array.isArray(bundle.entry))
    return blank(`${target.name}: bundle is not a transaction`);

  const resources: Json[] = [];
  const byUrl = new Map<string, Json>();
  for (const entry of bundle.entry) {
    if (!entry || typeof entry !== "object") continue;
    const resource = (entry as Json).resource;
    if (!resource || typeof resource !== "object") continue;
    const row = resource as Json;
    if (typeof row.resourceType !== "string") continue;
    resources.push(row);
    if (typeof (entry as Json).fullUrl === "string")
      byUrl.set((entry as Json).fullUrl as string, row);
  }
  const patients = resources.filter((r) => r.resourceType === "Patient");
  if (patients.length !== 1)
    return blank(
      patients.length === 0
        ? `${target.name}: bundle has no Patient`
        : `${target.name}: bundle has more than one Patient`,
    );
  const patientResource = patients[0]!;
  const name = officialName(patientResource);
  const dob = fullDay(
    typeof patientResource.birthDate === "string" ? patientResource.birthDate : undefined,
  );
  if (!name || !dob) {
    push("Patient", "Patient", "failed", null, true);
    return finish(null);
  }

  const auth: BasicAuth = target.auth;
  const allowHosts = [new URL(target.url).hostname];
  const base = target.url.replace(/\/+$/, "");
  const authorization = `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString("base64")}`;
  const request = async (
    method: "GET" | "POST",
    path: string,
    mode: "fhir" | "json",
    body?: Json,
  ): Promise<{ ok: boolean; status: number; json: unknown }> => {
    const res = await safeFetch(`${base}${path}`, {
      method,
      headers: {
        authorization,
        accept: mode === "fhir" ? "application/fhir+json" : "application/json",
        ...(body
          ? { "content-type": mode === "fhir" ? "application/fhir+json" : "application/json" }
          : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      allowHosts,
      timeoutMs,
      fetchFn,
      resolve,
    });
    const json: unknown = await res.json().catch(() => null);
    return { ok: res.status >= 200 && res.status < 300, status: res.status, json };
  };
  const reach = (err: unknown) => {
    const label = err instanceof NetError ? err.message : err instanceof Error ? err.name : "Error";
    return `could not reach ${target.name} (${label === "TimeoutError" ? "timed out" : label})`;
  };
  const lookup = async (
    path: string,
    pick: (rows: Json[]) => string | null,
    fallback: string,
  ): Promise<string> => {
    try {
      const res = await request("GET", path, "json");
      if (!res.ok) return fallback;
      return pick(resultsOf(res.json)) ?? fallback;
    } catch {
      return fallback;
    }
  };

  let refs: Refs;
  try {
    const settingRes = await request(
      "GET",
      `/ws/rest/v1/systemsetting?${new URLSearchParams({ q: "allergy.concept", v: "custom:(property,value)" })}`,
      "json",
    );
    const settingRows = settingRes.ok ? resultsOf(settingRes.json) : [];
    const username = auth.username;
    let provider = await lookup(
      `/ws/rest/v1/provider?${new URLSearchParams({ q: "Super User", limit: "20" })}`,
      (rows) => byName(rows, "Super User") ?? byName(rows, username),
      OPENMRS_FALLBACK.provider,
    );
    if (provider === OPENMRS_FALLBACK.provider && username.toLowerCase() !== "super user") {
      provider = await lookup(
        `/ws/rest/v1/provider?${new URLSearchParams({ q: username, limit: "20" })}`,
        (rows) => byName(rows, username) ?? byName(rows, "Super User"),
        OPENMRS_FALLBACK.provider,
      );
    }
    refs = {
      ...OPENMRS_FALLBACK,
      location: await lookup(
        `/ws/rest/v1/location?${new URLSearchParams({ tag: "Login Location", limit: "50" })}`,
        (rows) => idOf(rows[0]?.uuid),
        OPENMRS_FALLBACK.location,
      ),
      visitType: await lookup(
        "/ws/rest/v1/visittype?limit=100",
        (rows) => byName(rows, "Facility Visit"),
        OPENMRS_FALLBACK.visitType,
      ),
      encounterType: await lookup(
        "/ws/rest/v1/encountertype?limit=100",
        (rows) => byName(rows, "Visit Note"),
        OPENMRS_FALLBACK.encounterType,
      ),
      provider,
      encounterRole: await lookup(
        "/ws/rest/v1/encounterrole?limit=100",
        (rows) => byName(rows, "Clinician"),
        OPENMRS_FALLBACK.encounterRole,
      ),
      idSource: await lookup(
        "/ws/rest/v1/idgen/identifiersource?limit=50",
        (rows) => {
          const hit = rows.find((r) => /openmrs id/i.test(String(r.name ?? r.display ?? "")));
          return hit ? idOf(hit.uuid) : null;
        },
        OPENMRS_FALLBACK.idSource,
      ),
      idType: await lookup(
        `/ws/rest/v1/patientidentifiertype?${new URLSearchParams({ q: "OpenMRS ID", limit: "20" })}`,
        (rows) => byName(rows, "OpenMRS ID"),
        OPENMRS_FALLBACK.idType,
      ),
      careSetting: await lookup(
        "/ws/rest/v1/caresetting?limit=20",
        (rows) => byName(rows, "Outpatient"),
        OPENMRS_FALLBACK.careSetting,
      ),
      mild: settingUuid(settingRows, ["allergy.concept.severity.mild"]) ?? OPENMRS_FALLBACK.mild,
      moderate:
        settingUuid(settingRows, ["allergy.concept.severity.moderate"]) ??
        OPENMRS_FALLBACK.moderate,
      severe:
        settingUuid(settingRows, ["allergy.concept.severity.severe"]) ?? OPENMRS_FALLBACK.severe,
      otherAllergen:
        settingUuid(settingRows, [
          "allergy.concept.otherNonCoded",
          "allergy.concept.allergen.otherNonCoded",
        ]) ?? OPENMRS_FALLBACK.otherAllergen,
      reaction:
        settingUuid(settingRows, [
          "allergy.concept.reaction.other",
          "allergy.concept.otherReaction",
        ]) ?? OPENMRS_FALLBACK.reaction,
    };
  } catch (err) {
    return blank(reach(err));
  }

  const gender = ["male", "female", "other", "unknown"].includes(String(patientResource.gender))
    ? String(patientResource.gender)
    : "unknown";
  let patientUuid: string;
  try {
    const found = await request(
      "GET",
      `/ws/fhir2/R4/Patient?${new URLSearchParams({ family: name.family, given: name.given[0]!, birthdate: dob })}`,
      "fhir",
    );
    if (!found.ok) {
      push("Patient", "Patient", "failed", found.status, true);
      return finish(null);
    }
    const hits = bundleResources(found.json).filter((r) => {
      const names = asObjects(r.name);
      const named = names.some((n) => {
        const given = Array.isArray(n.given) ? n.given : [];
        return (
          norm(String(n.family ?? "")) === norm(name.family) &&
          given.some((g) => typeof g === "string" && norm(g) === norm(name.given[0]!))
        );
      });
      if (!named) return false;
      return typeof r.birthDate !== "string" || r.birthDate.slice(0, 10) === dob;
    });
    if (hits.length > 1) {
      push("Patient", "Patient", "failed", found.status, true);
      return finish(null, `${target.name}: more than one patient matches name and birth date`);
    }
    if (hits.length === 1) {
      const id = idOf(hits[0]!.id);
      if (!id) {
        push("Patient", "Patient", "failed", found.status, true);
        return finish(null, `${target.name}: patient match had no id`);
      }
      patientUuid = id;
      push("Patient", "Patient", "skipped-duplicate", found.status, true);
    } else {
      const issued = await request(
        "POST",
        `/ws/rest/v1/idgen/identifiersource/${refs.idSource}/identifier`,
        "json",
        {},
      );
      const identifier =
        issued.json && typeof issued.json === "object"
          ? (issued.json as Json).identifier
          : undefined;
      if (!issued.ok || typeof identifier !== "string" || !identifier.trim()) {
        push("Patient", "Patient", "failed", issued.ok ? null : issued.status, true);
        return finish(null);
      }
      const made = await request("POST", "/ws/fhir2/R4/Patient", "fhir", {
        resourceType: "Patient",
        identifier: [
          {
            use: "official",
            type: { coding: [{ code: refs.idType }], text: "OpenMRS ID" },
            value: identifier,
            extension: [
              {
                url: "http://fhir.openmrs.org/ext/patient/identifier#location",
                valueReference: { reference: `Location/${refs.location}`, type: "Location" },
              },
            ],
          },
        ],
        name: [{ use: "official", family: name.family, given: name.given }],
        gender,
        birthDate: dob,
      });
      const id = made.json && typeof made.json === "object" ? idOf((made.json as Json).id) : null;
      if (!made.ok || !id) {
        push("Patient", "Patient", "failed", made.status, true);
        return finish(null);
      }
      patientUuid = id;
      push("Patient", "Patient", "created", made.status, true);
    }
  } catch (err) {
    return finish(null, reach(err));
  }

  const day =
    fullDay(typeof bundle.timestamp === "string" ? bundle.timestamp : undefined) ??
    now.toISOString().slice(0, 10);
  const when = openMrsInstant(
    typeof bundle.timestamp === "string" ? bundle.timestamp : undefined,
    day,
  );

  const postEach = async (
    resourceType: string,
    api: string,
    path: string,
    mode: "fhir" | "json",
    items: { keys: string[]; body: Json; note?: DeliveryOutcome["note"] }[],
    existing: Set<string> | null,
    listStatus: number | null,
  ) => {
    if (existing === null) {
      for (let i = 0; i < items.length; i++) push(resourceType, api, "failed", listStatus, true);
      return;
    }
    for (const item of items) {
      if (item.keys.some((key) => existing.has(key))) {
        for (const key of item.keys) existing.add(key);
        push(resourceType, api, "skipped-duplicate", 200, true);
        continue;
      }
      try {
        const res = await request("POST", path, mode, item.body);
        if (res.ok) {
          for (const key of item.keys) existing.add(key);
          push(resourceType, api, "created", res.status, true, item.note);
        } else push(resourceType, api, "failed", res.status, true);
      } catch {
        push(resourceType, api, "failed", null, true);
      }
    }
  };

  const conceptCache = new Map<string, string | null>();
  const findConcept = async (source: string, code: string): Promise<string | null> => {
    const cacheKey = `${source}\0${code}`;
    if (conceptCache.has(cacheKey)) return conceptCache.get(cacheKey) ?? null;
    try {
      const res = await request(
        "GET",
        `/ws/rest/v1/concept?${new URLSearchParams({ source, code, limit: "1" })}`,
        "json",
      );
      const uuid = res.ok ? idOf(resultsOf(res.json)[0]?.uuid) : null;
      conceptCache.set(cacheKey, uuid);
      return uuid;
    } catch {
      conceptCache.set(cacheKey, null);
      return null;
    }
  };
  const findAnyConcept = async (sources: readonly string[], code: string) => {
    for (const source of sources) {
      const uuid = await findConcept(source, code);
      if (uuid) return uuid;
    }
    return null;
  };
  const findConceptByName = async (display: string): Promise<string | null> => {
    const cleaned = cleanConditionName(display);
    if (!cleaned) return null;
    const cacheKey = `name\0${norm(cleaned)}`;
    if (conceptCache.has(cacheKey)) return conceptCache.get(cacheKey) ?? null;
    try {
      const res = await request(
        "GET",
        `/ws/rest/v1/concept?${new URLSearchParams({
          q: cleaned,
          v: "custom:(uuid,display,conceptClass:(display))",
          limit: "20",
        })}`,
        "json",
      );
      const hit = (res.ok ? resultsOf(res.json) : []).find((row) => {
        const klass = row.conceptClass;
        const className =
          klass && typeof klass === "object"
            ? String((klass as Json).display ?? (klass as Json).name ?? "")
            : typeof klass === "string"
              ? klass
              : "";
        if (!NAME_CLASS.has(norm(className))) return false;
        const name = typeof row.display === "string" ? row.display : "";
        return norm(cleanConditionName(name)) === norm(cleaned);
      });
      const uuid = hit ? idOf(hit.uuid) : null;
      conceptCache.set(cacheKey, uuid);
      return uuid;
    } catch {
      conceptCache.set(cacheKey, null);
      return null;
    }
  };
  const lookupNamed = async (path: string, name: string, fallback: string): Promise<string> => {
    try {
      const res = await request(
        "GET",
        `${path}?${new URLSearchParams({ q: name, limit: "20" })}`,
        "json",
      );
      if (!res.ok) return fallback;
      return byName(resultsOf(res.json), name) ?? fallback;
    } catch {
      return fallback;
    }
  };
  let conceptMeta: {
    datatype: string;
    conceptClass: string;
    sameAs: string;
    source: string | null;
  } | null = null;
  const metaForConcepts = async () => {
    if (conceptMeta) return conceptMeta;
    let source: string | null = null;
    for (const name of ["SNOMED CT", "SNOMED-CT"]) {
      source = await lookupNamed("/ws/rest/v1/conceptsource", name, "").then((id) => id || null);
      if (source) break;
    }
    conceptMeta = {
      datatype: await lookupNamed("/ws/rest/v1/conceptdatatype", "N/A", CONCEPT_DATATYPE_NA),
      conceptClass: await lookupNamed(
        "/ws/rest/v1/conceptclass",
        "Diagnosis",
        CONCEPT_CLASS_DIAGNOSIS,
      ),
      sameAs: await lookupNamed("/ws/rest/v1/conceptmaptype", "SAME-AS", CONCEPT_MAP_SAME_AS),
      source,
    };
    return conceptMeta;
  };
  const referenceTerm = async (
    sourceUuid: string,
    code: string,
    name: string,
  ): Promise<string | null> => {
    try {
      const listed = await request(
        "GET",
        `/ws/rest/v1/conceptreferenceterm?${new URLSearchParams({ q: code, limit: "20" })}`,
        "json",
      );
      const found = (listed.ok ? resultsOf(listed.json) : []).find(
        (row) => String(row.code ?? "") === code,
      );
      const existing = found ? idOf(found.uuid) : null;
      if (existing) return existing;
      const made = await request("POST", "/ws/rest/v1/conceptreferenceterm", "json", {
        code,
        name,
        conceptSource: sourceUuid,
      });
      const uuid =
        made.ok && made.json && typeof made.json === "object"
          ? idOf((made.json as Json).uuid)
          : null;
      return uuid;
    } catch {
      return null;
    }
  };
  const createConcept = async (
    display: string,
    snomedCode: string | null,
  ): Promise<string | null> => {
    const meta = await metaForConcepts();
    let term: string | null = null;
    if (snomedCode && meta.source) term = await referenceTerm(meta.source, snomedCode, display);
    const body: Json = {
      names: [{ name: display, locale: "en", conceptNameType: "FULLY_SPECIFIED" }],
      datatype: meta.datatype,
      conceptClass: meta.conceptClass,
      ...(term ? { mappings: [{ conceptReferenceTerm: term, conceptMapType: meta.sameAs }] } : {}),
    };
    try {
      const made = await request("POST", "/ws/rest/v1/concept", "json", body);
      const uuid =
        made.ok && made.json && typeof made.json === "object"
          ? idOf((made.json as Json).uuid)
          : null;
      if (uuid && snomedCode) {
        conceptCache.set(`SNOMED CT\0${snomedCode}`, uuid);
        conceptCache.set(`SNOMED-CT\0${snomedCode}`, uuid);
      }
      if (uuid) conceptCache.set(`name\0${norm(display)}`, uuid);
      return uuid;
    } catch {
      return null;
    }
  };

  const conditions: { keys: string[]; body: Json; note?: DeliveryOutcome["note"] }[] = [];
  for (const resource of resources) {
    if (resource.resourceType !== "Condition" || enteredInError(resource)) continue;
    const title = conceptTitle(resource.code);
    if (!title) {
      push("Condition", "Condition", "failed", null, true);
      continue;
    }
    const snomed = snomedOf(resource.code);
    const icd = icdOf(resource.code);
    const cleaned = cleanConditionName(title);
    // The O3 Conditions widget reads FHIR2, which returns code: null for a nonCoded condition.
    // A name search, then an optional local concept, is what makes the row visible.
    let codedUuid = snomed ? await findAnyConcept(["SNOMED CT", "SNOMED-CT"], snomed.code) : null;
    codedUuid ??= icd ? await findAnyConcept(["ICD-10-CM", "ICD-10-WHO"], icd.code) : null;
    let note: DeliveryOutcome["note"];
    if (!codedUuid) codedUuid = await findConceptByName(title);
    if (!codedUuid && target.createConcepts) {
      codedUuid = await createConcept(cleaned || title, snomed?.code ?? null);
      if (codedUuid) note = "concept created";
    }
    if (!codedUuid) note = "created (non-coded; hidden in O3 chart)";
    const onset = fullDay(
      typeof resource.onsetDateTime === "string" ? resource.onsetDateTime : undefined,
    );
    const end = fullDay(
      typeof resource.abatementDateTime === "string" ? resource.abatementDateTime : undefined,
    );
    const label = cleaned || title;
    const keys = [
      `text:${norm(title)}`,
      `text:${norm(label)}`,
      ...(codedUuid ? [`concept:${codedUuid}`] : []),
    ];
    conditions.push({
      keys,
      ...(note ? { note } : {}),
      body: {
        patient: patientUuid,
        condition: codedUuid ? { coded: codedUuid } : { nonCoded: label },
        clinicalStatus: openMrsClinical(resource),
        verificationStatus: openMrsVerification(resource),
        onsetDate: onset ?? day,
        ...(end ? { endDate: end } : {}),
      },
    });
  }
  let conditionKeys: Set<string> | null = null;
  let conditionStatus: number | null = null;
  try {
    const listed = await request(
      "GET",
      `/ws/rest/v1/condition?${new URLSearchParams({ patientUuid, v: "full", limit: "100" })}`,
      "json",
    );
    conditionStatus = listed.status;
    if (listed.ok) {
      conditionKeys = new Set();
      for (const row of resultsOf(listed.json)) {
        const condition = row.condition;
        if (condition && typeof condition === "object") {
          const c = condition as Json;
          if (typeof c.nonCoded === "string" && c.nonCoded.trim())
            conditionKeys.add(`text:${norm(c.nonCoded)}`);
          const codedValue = c.coded;
          if (typeof codedValue === "string" && idOf(codedValue))
            conditionKeys.add(`concept:${codedValue}`);
          else if (codedValue && typeof codedValue === "object") {
            const id = idOf((codedValue as Json).uuid);
            if (id) conditionKeys.add(`concept:${id}`);
            const display = (codedValue as Json).display;
            if (typeof display === "string" && display.trim())
              conditionKeys.add(`text:${norm(display)}`);
          }
        }
        if (typeof row.display === "string" && row.display.trim())
          conditionKeys.add(`text:${norm(row.display)}`);
      }
    }
  } catch (err) {
    return finish(patientUuid, reach(err));
  }
  await postEach(
    "Condition",
    "Condition",
    "/ws/rest/v1/condition",
    "json",
    conditions,
    conditionKeys,
    conditionStatus,
  );

  const allergies: { keys: string[]; body: Json }[] = [];
  for (const resource of resources) {
    if (resource.resourceType !== "AllergyIntolerance" || enteredInError(resource)) continue;
    const title = conceptTitle(resource.code);
    if (!title) {
      push("AllergyIntolerance", "allergy", "failed", null, true);
      continue;
    }
    const reactionText = manifestation(resource);
    allergies.push({
      keys: [norm(title)],
      body: {
        allergen: {
          allergenType: allergenType(resource),
          codedAllergen: { uuid: refs.otherAllergen },
          nonCodedAllergen: title,
        },
        severity: { uuid: severityId(resource, refs) },
        comment: "",
        reactions: [
          {
            reaction: { uuid: refs.reaction },
            ...(reactionText ? { reactionNonCoded: reactionText } : {}),
          },
        ],
      },
    });
  }
  let allergyKeys: Set<string> | null = null;
  let allergyStatus: number | null = null;
  try {
    const listed = await request(
      "GET",
      `/ws/rest/v1/patient/${patientUuid}/allergy?limit=100`,
      "json",
    );
    allergyStatus = listed.status;
    if (listed.ok) {
      allergyKeys = new Set();
      for (const row of resultsOf(listed.json)) {
        const allergen = row.allergen;
        const non =
          allergen && typeof allergen === "object"
            ? (allergen as Json).nonCodedAllergen
            : undefined;
        if (typeof non === "string" && non.trim()) allergyKeys.add(norm(non));
        if (typeof row.display === "string" && row.display.trim())
          allergyKeys.add(norm(row.display));
      }
    }
  } catch (err) {
    return finish(patientUuid, reach(err));
  }
  await postEach(
    "AllergyIntolerance",
    "allergy",
    `/ws/rest/v1/patient/${patientUuid}/allergy`,
    "json",
    allergies,
    allergyKeys,
    allergyStatus,
  );

  const plans: MedPlan[] = [];
  let orders: { uuids: Set<string>; names: Set<string> } | null = null;
  let orderStatus: number | null = null;
  try {
    const listed = await request(
      "GET",
      `/ws/rest/v1/order?${new URLSearchParams({
        patient: patientUuid,
        limit: "100",
        v: "custom:(uuid,drug:(uuid,display,name))",
      })}`,
      "json",
    );
    orderStatus = listed.status;
    if (listed.ok) {
      orders = { uuids: new Set(), names: new Set() };
      for (const row of resultsOf(listed.json)) {
        const drug = row.drug;
        if (drug && typeof drug === "object") {
          const id = idOf((drug as Json).uuid);
          if (id) orders.uuids.add(id);
          const drugName = (drug as Json).display ?? (drug as Json).name;
          if (typeof drugName === "string" && drugName.trim()) orders.names.add(norm(drugName));
        }
      }
    }
  } catch (err) {
    return finish(patientUuid, reach(err));
  }
  for (const resource of resources) {
    if (
      resource.resourceType !== "MedicationRequest" &&
      resource.resourceType !== "MedicationStatement"
    )
      continue;
    if (enteredInError(resource)) continue;
    const title = medTitle(resource, byUrl);
    if (!title) {
      push(resource.resourceType, "order", "failed", null, true);
      continue;
    }
    if (resource.status === "stopped" || resource.status === "completed") {
      plans.push({ kind: "inactive", resourceType: resource.resourceType, title });
      continue;
    }
    const label = parseMedLabel(title);
    let drug: string | null = null;
    try {
      const found = await request(
        "GET",
        `/ws/rest/v1/drug?${new URLSearchParams({ q: label?.generic || title, limit: "20" })}`,
        "json",
      );
      if (!found.ok) {
        push(resource.resourceType, "order", "failed", found.status, true);
        continue;
      }
      const hit = resultsOf(found.json).find((row) => {
        const display = typeof row.display === "string" ? row.display : "";
        const drugName = typeof row.name === "string" ? row.name : "";
        if (norm(display) === norm(title) || norm(drugName) === norm(title)) return true;
        if (!label) return false;
        const candidate = parseMedLabel(display) ?? parseMedLabel(drugName);
        return candidate ? sameMed(candidate, label) : false;
      });
      drug = hit ? idOf(hit.uuid) : null;
    } catch (err) {
      return finish(patientUuid, reach(err));
    }
    if (!drug) {
      plans.push({ kind: "noted", resourceType: resource.resourceType, title });
      continue;
    }
    if (!orders) {
      push(resource.resourceType, "order", "failed", orderStatus, true);
      continue;
    }
    const already = [...orders.names].some((name) => {
      if (norm(name) === norm(title)) return true;
      const parsed = parseMedLabel(name);
      return label && parsed ? sameMed(parsed, label) : false;
    });
    if (orders.uuids.has(drug) || already) {
      push(resource.resourceType, "order", "skipped-duplicate", 200, true);
      continue;
    }
    plans.push({
      kind: "order",
      resourceType: resource.resourceType,
      title,
      drug,
      sig: sigOf(resource),
    });
  }

  const counts: Record<string, number> = {};
  for (const resource of resources)
    counts[resource.resourceType as string] = (counts[resource.resourceType as string] ?? 0) + 1;
  const noted = plans.filter((p): p is Extract<MedPlan, { kind: "noted" }> => p.kind === "noted");
  const inactive = plans.filter(
    (p): p is Extract<MedPlan, { kind: "inactive" }> => p.kind === "inactive",
  );
  const toOrder = plans.filter((p): p is Extract<MedPlan, { kind: "order" }> => p.kind === "order");
  const documents = documentLabels(resources);
  const immunizations = resources
    .filter((r) => r.resourceType === "Immunization" && !enteredInError(r))
    .map((r) => conceptTitle(r.vaccineCode))
    .filter(Boolean);
  let encounterUuid: string | null = null;
  try {
    const visit = await request("POST", "/ws/rest/v1/visit", "json", {
      patient: patientUuid,
      visitType: refs.visitType,
      location: refs.location,
      startDatetime: when,
    });
    const visitUuid =
      visit.json && typeof visit.json === "object" ? idOf((visit.json as Json).uuid) : null;
    if (!visit.ok || !visitUuid) {
      push("Encounter", "visit", "failed", visit.status, false);
      for (const plan of noted) push(plan.resourceType, "order", "failed", visit.status, true);
      for (const plan of inactive) push(plan.resourceType, "order", "failed", visit.status, true);
      for (const plan of toOrder) push(plan.resourceType, "order", "failed", visit.status, true);
      return finish(patientUuid);
    }
    push("Encounter", "visit", "created", visit.status, false);
    const encounter = await request("POST", "/ws/rest/v1/encounter", "json", {
      patient: patientUuid,
      encounterType: refs.encounterType,
      location: refs.location,
      visit: visitUuid,
      encounterDatetime: when,
      encounterProviders: [{ provider: refs.provider, encounterRole: refs.encounterRole }],
      obs: [
        {
          concept: refs.noteConcept,
          value: noteText({
            source: sourceLabelOf(resources),
            counts,
            noted: noted.map((p) => p.title),
            inactive: inactive.map((p) => p.title),
            documents,
            immunizations,
          }),
          obsDatetime: when,
        },
      ],
    });
    encounterUuid =
      encounter.json && typeof encounter.json === "object"
        ? idOf((encounter.json as Json).uuid)
        : null;
    if (!encounter.ok || !encounterUuid) {
      push("DocumentReference", "encounter", "failed", encounter.status, false);
      for (const plan of noted) push(plan.resourceType, "order", "failed", encounter.status, true);
      for (const plan of inactive)
        push(plan.resourceType, "order", "failed", encounter.status, true);
      for (const plan of toOrder)
        push(plan.resourceType, "order", "failed", encounter.status, true);
      return finish(patientUuid);
    }
    push("DocumentReference", "encounter", "created", encounter.status, false);
    for (const plan of noted) push(plan.resourceType, "order", "noted, not ordered", null, false);
    for (const plan of inactive) push(plan.resourceType, "order", "skipped-inactive", null, false);
  } catch (err) {
    return finish(patientUuid, reach(err));
  }
  for (const plan of toOrder) {
    try {
      const ordered = await request("POST", "/ws/rest/v1/order", "json", {
        type: "drugorder",
        patient: patientUuid,
        encounter: encounterUuid,
        careSetting: refs.careSetting,
        orderer: refs.provider,
        drug: plan.drug,
        dosingType: "org.openmrs.FreeTextDosingInstructions",
        dosingInstructions: plan.sig,
        action: "NEW",
        urgency: "ROUTINE",
        quantity: 30,
        quantityUnits: refs.tablet,
        numRefills: 0,
      });
      push(plan.resourceType, "order", ordered.ok ? "created" : "failed", ordered.status, true);
    } catch {
      push(plan.resourceType, "order", "failed", null, true);
    }
  }
  return finish(patientUuid);
}
