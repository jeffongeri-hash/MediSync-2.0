// OpenEMR 7.0.3 receiving target. Its FHIR API does not create clinical resources, so an approved US Core
// transaction is written through the Standard API instead. Outcomes record status codes only. Request bodies
// carry the chart text; nothing here logs them, and errors never echo a response body.
import type { Delivery, DeliveryOutcome, OpenEmrSite, TransferTarget } from "@/export/deliver";
import { OPENEMR_SITE_DEFAULT } from "@/export/deliver";
import { authTokenUrl, isPasswordGrant, passwordGrantToken } from "@/export/oauth";
import { SYSTEM, normalizeSystem } from "@/mapping/systems";
import { demoBlocksOutsideHost } from "@/security/demo";
import type { ResolveFn } from "@/security/net";
import { NetError, safeFetch } from "@/security/net";

type Json = Record<string, unknown>;

const DAY = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}:\d{2}))?/;
const ID = /^[A-Za-z0-9._-]{1,64}$/;

const RACE: Record<string, string> = {
  "1002-5": "amer_ind_or_alaska_native",
  "2028-9": "Asian",
  "2054-5": "black_or_afri_amer",
  "2076-8": "native_hawai_or_pac_island",
  "2106-3": "white",
};
const ETHNICITY: Record<string, string> = {
  "2135-2": "hisp_or_latin",
  "2186-5": "not_hisp_or_latin",
};
const TITLE: Record<string, string> = { mr: "Mr", mrs: "Mrs", ms: "Ms", miss: "Miss", dr: "Dr" };
const CODE_TYPE: Record<string, string> = {
  [SYSTEM.ICD10CM]: "ICD10",
  "http://hl7.org/fhir/sid/icd-10": "ICD10",
  [SYSTEM.SNOMED]: "SNOMED-CT",
};
const VITAL_FIELD: Record<string, string> = {
  "8480-6": "bps",
  "8462-4": "bpd",
  "8867-4": "pulse",
  "9279-1": "respiration",
  "8310-5": "temperature",
  "29463-7": "weight",
  "8302-2": "height",
  "59408-5": "oxygen_saturation",
  "2708-6": "oxygen_saturation",
  "9843-4": "head_circ",
  "56115-9": "waist_circ",
};

export type Mapped = { ok: true; body: Json } | { ok: false };

const clip = (value: string, max: number) => {
  const t = value.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max);
};

/** `YYYY-MM-DD`, or null when the FHIR date is missing the month or day. */
export function openEmrDay(value: string | undefined): string | null {
  return DAY.exec(value ?? "")?.[1] ?? null;
}

/** `YYYY-MM-DD HH:MM:SS`. OpenEMR rejects a date-only allergy/medication begdate and any `T`. */
export function openEmrDateTime(value: string | undefined): string | null {
  const m = DAY.exec(value ?? "");
  if (!m?.[1]) return null;
  return `${m[1]} ${m[2] ?? "00:00:00"}`;
}

function asObjects(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter((x): x is Json => !!x && typeof x === "object") : [];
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

function diagnosisOf(cc: unknown): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const c of asObjects((cc as Json | undefined)?.coding)) {
    if (typeof c.system !== "string" || typeof c.code !== "string" || !c.code) continue;
    const type = CODE_TYPE[normalizeSystem(c.system)];
    if (!type || seen.has(type)) continue;
    seen.add(type);
    parts.push(`${type}:${c.code}`);
  }
  parts.sort((a, b) => (a.startsWith("ICD10:") ? 0 : 1) - (b.startsWith("ICD10:") ? 0 : 1));
  return parts.join(";");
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

function ombCode(resource: Json, suffix: string): string | null {
  const ext = asObjects(resource.extension).find(
    (e) => typeof e.url === "string" && e.url.endsWith(suffix),
  );
  const omb = asObjects(ext?.extension).find((e) => e.url === "ombCategory");
  const coding = omb?.valueCoding;
  return coding && typeof coding === "object" && typeof (coding as Json).code === "string"
    ? ((coding as Json).code as string)
    : null;
}

function officialName(resource: Json): { family: string; given: string[]; prefix?: string } | null {
  const names = asObjects(resource.name);
  const official = names.find((n) => n.use === "official") ?? names[0];
  if (!official || typeof official.family !== "string" || !official.family.trim()) return null;
  const given = Array.isArray(official.given)
    ? official.given.filter((g): g is string => typeof g === "string" && g.trim().length > 0)
    : [];
  if (!given.length) return null;
  const prefix = Array.isArray(official.prefix)
    ? official.prefix.find((p): p is string => typeof p === "string")
    : undefined;
  return {
    family: official.family.trim(),
    given: given.map((g) => g.trim()),
    ...(prefix ? { prefix } : {}),
  };
}

function sexOf(resource: Json): "Male" | "Female" | "Unknown" {
  if (resource.gender === "male") return "Male";
  if (resource.gender === "female") return "Female";
  return "Unknown";
}

function countryOf(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const v = value.trim().toUpperCase();
  if (v === "USA" || v === "UNITED STATES") return "US";
  return /^[A-Z]{2}$/.test(v) ? v : undefined;
}

/** Patient demographics. Fails closed when the family name, given name, or full birth date is missing. */
export function mapPatient(resource: Json): Mapped {
  const name = officialName(resource);
  const birth = typeof resource.birthDate === "string" ? resource.birthDate : undefined;
  const dob = openEmrDay(birth);
  if (!name || !dob) return { ok: false };
  const body: Json = {
    fname: clip(name.given[0]!, 255),
    lname: clip(name.family, 255),
    DOB: dob,
    sex: sexOf(resource),
  };
  if (name.given[1]) body.mname = clip(name.given[1], 255);
  const title = name.prefix ? TITLE[name.prefix.toLowerCase().replace(/\./g, "")] : undefined;
  if (title) body.title = title;
  const address =
    asObjects(resource.address).find((a) => a.use === "home") ?? asObjects(resource.address)[0];
  if (address) {
    const line = Array.isArray(address.line)
      ? address.line.filter((l): l is string => typeof l === "string" && l.trim().length > 0)
      : [];
    if (line.length) body.street = clip(line.join(", "), 255);
    if (typeof address.city === "string" && address.city.trim())
      body.city = clip(address.city, 255);
    if (typeof address.state === "string" && address.state.trim())
      body.state = clip(address.state, 255);
    if (typeof address.postalCode === "string" && address.postalCode.trim())
      body.postal_code = clip(address.postalCode, 20);
    const country = countryOf(address.country);
    if (country) body.country_code = country;
  }
  const phone = asObjects(resource.telecom).find(
    (t) => t.system === "phone" && typeof t.value === "string",
  );
  if (phone && typeof phone.value === "string") body.phone_contact = clip(phone.value, 255);
  const race = RACE[ombCode(resource, "us-core-race") ?? ""];
  const ethnicity = ETHNICITY[ombCode(resource, "us-core-ethnicity") ?? ""];
  if (race) body.race = race;
  if (ethnicity) body.ethnicity = ethnicity;
  return { ok: true, body };
}

function firstDate(resource: Json, fields: string[]): string | undefined {
  for (const field of fields) {
    const value = resource[field];
    if (typeof value === "string" && value) return value;
  }
  const period = resource.effectivePeriod;
  if (period && typeof period === "object" && typeof (period as Json).start === "string")
    return (period as Json).start as string;
  return undefined;
}

function endDate(resource: Json): string | undefined {
  if (typeof resource.abatementDateTime === "string") return resource.abatementDateTime;
  const period = resource.effectivePeriod;
  if (period && typeof period === "object" && typeof (period as Json).end === "string")
    return (period as Json).end as string;
  return undefined;
}

export function mapCondition(resource: Json, transferDay: string): Mapped {
  const title = conceptTitle(resource.code);
  if (!title) return { ok: false };
  const beg = openEmrDay(firstDate(resource, ["onsetDateTime", "recordedDate"])) ?? transferDay;
  const end = openEmrDay(endDate(resource));
  return {
    ok: true,
    body: { title, begdate: beg, enddate: end, diagnosis: diagnosisOf(resource.code) },
  };
}

export function mapAllergy(resource: Json, transferDay: string): Mapped {
  const title = conceptTitle(resource.code);
  if (!title) return { ok: false };
  const beg =
    openEmrDateTime(firstDate(resource, ["onsetDateTime", "recordedDate"])) ??
    `${transferDay} 00:00:00`;
  const endRaw = endDate(resource);
  return {
    ok: true,
    body: { title, begdate: beg, enddate: endRaw ? openEmrDateTime(endRaw) : null, diagnosis: "" },
  };
}

function referenceTitle(ref: unknown, byUrl: ReadonlyMap<string, Json>): string {
  if (!ref || typeof ref !== "object") return "";
  const o = ref as Json;
  if (typeof o.reference === "string") {
    const fromBundle = conceptTitle(byUrl.get(o.reference)?.code);
    if (fromBundle) return fromBundle;
  }
  return typeof o.display === "string" && o.display.trim() ? clip(o.display, 255) : "";
}

/** Codeable concept, else the bundled Medication, else medicationReference.display (Epic often sends only that). */
export function medicationTitle(resource: Json, byUrl: ReadonlyMap<string, Json>): string {
  return (
    conceptTitle(resource.medicationCodeableConcept) ||
    referenceTitle(resource.medicationReference, byUrl)
  );
}

const inactiveMed = (resource: Json) =>
  resource.status === "stopped" || resource.status === "completed";

export function mapMedication(
  resource: Json,
  byUrl: ReadonlyMap<string, Json>,
  transferDay: string,
): Mapped {
  const title = medicationTitle(resource, byUrl);
  if (!title) return { ok: false };
  const beg =
    openEmrDateTime(firstDate(resource, ["authoredOn", "effectiveDateTime"])) ??
    `${transferDay} 00:00:00`;
  const endRaw = endDate(resource);
  // A stopped or completed order must not stay open. Close it on the transfer day when the source has no end.
  const end = endRaw
    ? openEmrDateTime(endRaw)
    : inactiveMed(resource)
      ? `${transferDay} 00:00:00`
      : null;
  return { ok: true, body: { title, begdate: beg, enddate: end, diagnosis: "" } };
}

export function mapEncounter(date: string, sourceLabel: string, site: OpenEmrSite): Json {
  return {
    date,
    onset_date: "",
    reason: clip(`MediSync transfer from ${sourceLabel}`, 255),
    facility: site.facility,
    pc_catid: site.categoryId,
    facility_id: site.facilityId,
    billing_facility: site.billingFacility,
    sensitivity: "normal",
    referral_source: "",
    pos_code: "11",
    external_id: "",
    provider_id: site.providerId,
    class_code: "AMB",
  };
}

export function sourceLabelOf(resources: readonly Json[]): string {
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

function attachmentText(att: Json): { title?: string; text?: string } {
  const title =
    typeof att.title === "string" && att.title.trim() ? clip(att.title, 120) : undefined;
  const type = typeof att.contentType === "string" ? att.contentType.toLowerCase() : "";
  const textual =
    !type || type.startsWith("text/") || type.includes("xml") || type.includes("json");
  if (!textual || typeof att.data !== "string" || !att.data) return { ...(title ? { title } : {}) };
  const raw = Buffer.from(att.data, "base64").toString("utf8");
  if (!raw.trim() || raw.includes("\u0000")) return { ...(title ? { title } : {}) };
  const text = type.includes("html") || type.includes("xml") ? raw.replace(/<[^>]+>/g, " ") : raw;
  const cleaned = clip(text, 500);
  return { ...(title ? { title } : {}), ...(cleaned ? { text: cleaned } : {}) };
}

function documentsOf(resources: readonly Json[]): { title: string; text?: string }[] {
  const out: { title: string; text?: string }[] = [];
  for (const resource of resources) {
    if (resource.resourceType !== "DocumentReference" || enteredInError(resource)) continue;
    const fallback = conceptTitle(resource.type) || "Document";
    let any = false;
    for (const content of asObjects(resource.content)) {
      const att = content.attachment;
      if (!att || typeof att !== "object") continue;
      const parsed = attachmentText(att as Json);
      out.push({ title: parsed.title || fallback, ...(parsed.text ? { text: parsed.text } : {}) });
      any = true;
    }
    if (!any && fallback !== "Document") out.push({ title: fallback });
  }
  return out;
}

/** SOAP sections are each at least two characters, which OpenEMR requires. */
export function mapSoap(input: {
  sourceLabel: string;
  counts: Record<string, number>;
  documents: { title: string; text?: string }[];
  immunizations: string[];
  inactiveMeds?: string[];
}): Json {
  const n = (type: string) => input.counts[type] ?? 0;
  const meds = n("MedicationRequest") + n("MedicationStatement");
  const docs = input.documents
    .slice(0, 20)
    .map((d) => (d.text ? `${d.title}: ${d.text}` : d.title));
  const shots = input.immunizations.slice(0, 30);
  const inactive = (input.inactiveMeds ?? []).slice(0, 30);
  const plan = [
    shots.length
      ? `Review the transferred problems, allergies, and medications. Immunizations were not written as rows: ${shots.join(", ")}.`
      : "Review the transferred problems, allergies, and medications. No immunizations were in this transfer.",
    inactive.length
      ? `Inactive medications were closed on the transfer day and not left active: ${inactive.join(", ")}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    subjective: clip(`Records transferred from ${input.sourceLabel}.`, 2000),
    objective: clip(
      docs.length
        ? `Documents: ${docs.join(" | ")}`
        : "No document text was included in this transfer.",
      4000,
    ),
    assessment: clip(
      `Counts: ${n("Condition")} problems, ${n("AllergyIntolerance")} allergies, ${meds} medications, ${n("Immunization")} immunizations, ${n("Observation")} observations, ${n("Procedure")} procedures, ${n("DiagnosticReport")} reports, ${n("Encounter")} source encounters.`,
      2000,
    ),
    plan: clip(plan, 4000),
  };
}

function loincOf(code: unknown): string | null {
  for (const c of asObjects((code as Json | undefined)?.coding)) {
    if (typeof c.system !== "string" || typeof c.code !== "string") continue;
    if (normalizeSystem(c.system) === SYSTEM.LOINC) return c.code;
  }
  return null;
}

function quantityOf(value: unknown): { value: number; unit: string } | null {
  if (!value || typeof value !== "object") return null;
  const q = value as Json;
  if (typeof q.value !== "number" || !Number.isFinite(q.value)) return null;
  const unit = typeof q.code === "string" ? q.code : typeof q.unit === "string" ? q.unit : "";
  return { value: q.value, unit };
}

function vitalNumber(field: string, value: number, unit: string): string | null {
  const u = unit.trim();
  const n = (x: number) => {
    const r = Math.round(x * 10) / 10;
    return Number.isInteger(r) ? String(r) : r.toFixed(1);
  };
  if (
    field === "bps" ||
    field === "bpd" ||
    field === "pulse" ||
    field === "respiration" ||
    field === "oxygen_saturation"
  )
    return n(value);
  if (field === "weight") {
    if (u === "kg") return n(value * 2.2046226218);
    if (u === "[lb_av]" || u === "lb" || u === "lbs") return n(value);
    return null;
  }
  if (field === "height" || field === "head_circ" || field === "waist_circ") {
    if (u === "cm") return n(value / 2.54);
    if (u === "[in_i]" || u === "in" || u === "[in_us]") return n(value);
    return null;
  }
  if (field === "temperature") {
    if (u === "Cel" || u === "degC") return n((value * 9) / 5 + 32);
    if (u === "[degF]" || u === "degF") return n(value);
    return null;
  }
  return null;
}

/** The latest vital-sign set, in OpenEMR units (lb, inches, Fahrenheit). Empty when nothing converts. */
export function mapVital(observations: readonly Json[]): { body: Json; indexes: number[] } | null {
  const hits: { index: number; day: string; field: string; value: string }[] = [];
  const consider = (index: number, day: string, code: unknown, quantity: unknown) => {
    const field = VITAL_FIELD[loincOf(code) ?? ""];
    const q = quantityOf(quantity);
    if (!field || !q) return;
    const value = vitalNumber(field, q.value, q.unit);
    if (value) hits.push({ index, day, field, value });
  };
  observations.forEach((obs, index) => {
    const day =
      openEmrDay(typeof obs.effectiveDateTime === "string" ? obs.effectiveDateTime : undefined) ??
      "";
    consider(index, day, obs.code, obs.valueQuantity);
    for (const component of asObjects(obs.component))
      consider(index, day, component.code, component.valueQuantity);
  });
  if (!hits.length) return null;
  const latest = hits.reduce((a, b) => (a.day >= b.day ? a : b)).day;
  const body: Json = {};
  const indexes = new Set<number>();
  for (const hit of hits) {
    if (hit.day !== latest) continue;
    body[hit.field] = hit.value;
    indexes.add(hit.index);
  }
  return { body, indexes: [...indexes] };
}

function rowsOf(json: unknown): Json[] {
  if (!json || typeof json !== "object") return [];
  const data = (json as Json).data;
  if (Array.isArray(data)) return data.filter((x): x is Json => !!x && typeof x === "object");
  if (!data || typeof data !== "object") return [];
  const o = data as Json;
  const values = Object.values(o);
  const nested = values.filter((x): x is Json => !!x && typeof x === "object");
  // A PHP list can arrive as an object of rows. A single record (patient, encounter) has scalar fields.
  return nested.length > 0 && nested.length === values.length ? nested : [o];
}

function hasValidationErrors(json: unknown): boolean {
  if (!json || typeof json !== "object") return false;
  const nonempty = (value: unknown) =>
    Array.isArray(value)
      ? value.length > 0
      : !!value && typeof value === "object" && Object.keys(value).length > 0;
  const body = json as Json;
  return nonempty(body.validationErrors) || nonempty(body.internalErrors);
}

function idOf(value: unknown): string | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && ID.test(value)) return value;
  return null;
}

function dataOf(json: unknown): Json | null {
  return rowsOf(json)[0] ?? null;
}

const normTitle = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

function matchPatients(json: unknown, fname: string, lname: string, dob: string): Json[] {
  return rowsOf(json).filter((row) => {
    const f = typeof row.fname === "string" ? row.fname : "";
    const l = typeof row.lname === "string" ? row.lname : "";
    const d = typeof row.DOB === "string" ? row.DOB : typeof row.dob === "string" ? row.dob : "";
    const nameOk =
      !f && !l ? true : normTitle(f) === normTitle(fname) && normTitle(l) === normTitle(lname);
    const dobOk = !d || d.slice(0, 10) === dob;
    return nameOk && dobOk;
  });
}

function reachError(name: string, err: unknown): string {
  const label = err instanceof NetError ? err.message : err instanceof Error ? err.name : "Error";
  return `could not reach ${name} (${label === "TimeoutError" ? "timed out" : label})`;
}

type CallResult = { ok: boolean; status: number; json: unknown };

/**
 * Writes one approved bundle into OpenEMR. Re-sending matches the patient on name plus birth date and
 * problems, allergies, and medications on title, and skips those rows. Each send still adds one encounter
 * and one SOAP note for the transfer day.
 */
export async function deliverOpenEmr(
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
  ) => {
    outcomes.push({ resourceType, api, result, httpStatus });
    if (count && result === "created") created[resourceType] = (created[resourceType] ?? 0) + 1;
  };

  const tokenUrl = authTokenUrl(target.auth);
  if (demoBlocksOutsideHost(target.url, env) || (tokenUrl && demoBlocksOutsideHost(tokenUrl, env)))
    return blank("demo mode does not send to outside hosts");
  if (!target.auth || !isPasswordGrant(target.auth))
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
  const mappedPatient = mapPatient(patients[0]!);
  if (!mappedPatient.ok) {
    push("Patient", "patient", "failed", null, true);
    return finish(null);
  }

  const auth = target.auth;
  const allowHosts = [new URL(target.url).hostname, new URL(auth.tokenUrl).hostname];
  const base = target.url.replace(/\/+$/, "");
  let token: string;
  try {
    token = await passwordGrantToken(auth, { allowHosts, fetchFn, resolve });
  } catch (err) {
    return blank(reachError(target.name, err));
  }

  const request = async (
    method: "GET" | "POST",
    path: string,
    body?: Json,
  ): Promise<CallResult> => {
    const res = await safeFetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      allowHosts,
      timeoutMs,
      fetchFn,
      resolve,
    });
    const json: unknown = await res.json().catch(() => null);
    return {
      ok: res.status >= 200 && res.status < 300 && !hasValidationErrors(json),
      status: res.status,
      json,
    };
  };

  const fname = mappedPatient.body.fname as string;
  const lname = mappedPatient.body.lname as string;
  const dob = mappedPatient.body.DOB as string;
  let patient: { pid: string; uuid: string };
  try {
    const listed = await request(
      "GET",
      `/api/patient?${new URLSearchParams({ fname, lname, DOB: dob })}`,
    );
    if (!listed.ok) {
      push("Patient", "patient", "failed", listed.status, true);
      return finish(null);
    }
    const hits = matchPatients(listed.json, fname, lname, dob);
    if (hits.length > 1) {
      push("Patient", "patient", "failed", listed.status, true);
      return finish(null, `${target.name}: more than one patient matches name and birth date`);
    }
    if (hits.length === 1) {
      const pid = idOf(hits[0]!.pid);
      const uuid = idOf(hits[0]!.uuid);
      if (!pid || !uuid) {
        push("Patient", "patient", "failed", listed.status, true);
        return finish(null, `${target.name}: patient match had no id`);
      }
      patient = { pid, uuid };
      push("Patient", "patient", "skipped-duplicate", listed.status, true);
    } else {
      const made = await request("POST", "/api/patient", mappedPatient.body);
      if (!made.ok) {
        push("Patient", "patient", "failed", made.status, true);
        return finish(null);
      }
      const data = dataOf(made.json);
      const pid = idOf(data?.pid);
      let uuid = idOf(data?.uuid);
      if (pid && !uuid) {
        const again = await request(
          "GET",
          `/api/patient?${new URLSearchParams({ fname, lname, DOB: dob })}`,
        );
        const retry = again.ok ? matchPatients(again.json, fname, lname, dob) : [];
        if (retry.length === 1) uuid = idOf(retry[0]!.uuid);
      }
      if (!pid || !uuid) {
        push("Patient", "patient", "failed", made.status, true);
        return finish(pid, `${target.name}: patient was not assigned an id`);
      }
      patient = { pid, uuid };
      push("Patient", "patient", "created", made.status, true);
    }
  } catch (err) {
    return finish(null, reachError(target.name, err));
  }

  const writeRows = async (
    resourceType: string,
    api: string,
    items: { title: string; body: Json }[],
    path: string,
  ) => {
    if (!items.length) return;
    let titles: string[];
    try {
      const listed = await request("GET", path);
      // OpenEMR 7.0.3 answers 404 with a JSON null body when the patient has no rows in the list.
      if (!listed.ok && !(listed.status === 404 && listed.json == null)) {
        for (let i = 0; i < items.length; i++)
          push(resourceType, api, "failed", listed.status, true);
        return;
      }
      titles = rowsOf(listed.json)
        .map((row) => (typeof row.title === "string" ? row.title : ""))
        .filter(Boolean);
    } catch {
      for (let i = 0; i < items.length; i++) push(resourceType, api, "failed", null, true);
      return;
    }
    const seen = new Set(titles.map(normTitle));
    for (const item of items) {
      const key = normTitle(item.title);
      if (seen.has(key)) {
        push(resourceType, api, "skipped-duplicate", 200, true);
        continue;
      }
      try {
        const res = await request("POST", path, item.body);
        if (res.ok) {
          seen.add(key);
          push(resourceType, api, "created", res.status, true);
        } else push(resourceType, api, "failed", res.status, true);
      } catch {
        push(resourceType, api, "failed", null, true);
      }
    }
  };

  const take = (type: string, map: (resource: Json) => Mapped) => {
    const items: { title: string; body: Json }[] = [];
    for (const resource of resources) {
      if (resource.resourceType !== type || enteredInError(resource)) continue;
      const mapped = map(resource);
      if (!mapped.ok) {
        push(
          type,
          type === "Condition"
            ? "medical_problem"
            : type === "AllergyIntolerance"
              ? "allergy"
              : "medication",
          "failed",
          null,
          true,
        );
        continue;
      }
      items.push({ title: String(mapped.body.title), body: mapped.body });
    }
    return items;
  };

  const day =
    openEmrDay(typeof bundle.timestamp === "string" ? bundle.timestamp : undefined) ??
    now.toISOString().slice(0, 10);
  await writeRows(
    "Condition",
    "medical_problem",
    take("Condition", (r) => mapCondition(r, day)),
    `/api/patient/${patient.uuid}/medical_problem`,
  );
  await writeRows(
    "AllergyIntolerance",
    "allergy",
    take("AllergyIntolerance", (r) => mapAllergy(r, day)),
    `/api/patient/${patient.uuid}/allergy`,
  );
  await writeRows(
    "MedicationRequest",
    "medication",
    take("MedicationRequest", (r) => mapMedication(r, byUrl, day)),
    `/api/patient/${patient.pid}/medication`,
  );
  await writeRows(
    "MedicationStatement",
    "medication",
    take("MedicationStatement", (r) => mapMedication(r, byUrl, day)),
    `/api/patient/${patient.pid}/medication`,
  );

  const counts: Record<string, number> = {};
  for (const resource of resources) {
    if (typeof resource.resourceType === "string")
      counts[resource.resourceType] = (counts[resource.resourceType] ?? 0) + 1;
  }
  const immunizations = resources
    .filter((r) => r.resourceType === "Immunization" && !enteredInError(r))
    .map((r) => conceptTitle(r.vaccineCode))
    .filter(Boolean);
  const site = target.site ?? OPENEMR_SITE_DEFAULT;
  try {
    const encounter = await request(
      "POST",
      `/api/patient/${patient.uuid}/encounter`,
      mapEncounter(day, sourceLabelOf(resources), site),
    );
    const eid = idOf(dataOf(encounter.json)?.eid) ?? idOf(dataOf(encounter.json)?.encounter);
    if (!encounter.ok || !eid) {
      push("Encounter", "encounter", "failed", encounter.status, false);
      return finish(patient.uuid);
    }
    push("Encounter", "encounter", "created", encounter.status, false);
    const note = await request(
      "POST",
      `/api/patient/${patient.pid}/encounter/${eid}/soap_note`,
      mapSoap({
        sourceLabel: sourceLabelOf(resources),
        counts,
        documents: documentsOf(resources),
        immunizations,
        inactiveMeds: resources
          .filter(
            (r) =>
              (r.resourceType === "MedicationRequest" ||
                r.resourceType === "MedicationStatement") &&
              inactiveMed(r) &&
              !enteredInError(r),
          )
          .map((r) => medicationTitle(r, byUrl))
          .filter(Boolean),
      }),
    );
    push("soap_note", "soap_note", note.ok ? "created" : "failed", note.status, false);
    const observations = resources.filter(
      (r) => r.resourceType === "Observation" && !enteredInError(r),
    );
    const vital = mapVital(observations);
    if (vital) {
      let status: number | null = null;
      let ok = false;
      try {
        const posted = await request(
          "POST",
          `/api/patient/${patient.pid}/encounter/${eid}/vital`,
          vital.body,
        );
        status = posted.status;
        ok = posted.ok;
      } catch {
        status = null;
      }
      for (let i = 0; i < vital.indexes.length; i++)
        push("Observation", "vital", ok ? "created" : "failed", status, true);
    }
  } catch (err) {
    return finish(patient.uuid, reachError(target.name, err));
  }
  return finish(patient.uuid);
}
