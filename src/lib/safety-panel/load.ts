// Server-side loader: builds the deterministic safety panel for each demo patient from Postgres
// (canonical_resources: FHIR resources, DocumentReference notes, Encounter.reasonCode).
// Synthetic data only.
import type { Db } from "@/db";
import {
  chosenEncounter,
  chartDocsFromFhir,
  chiefComplaintFromEncounters,
  buildSafetyPanelView,
  type EncounterLike,
  type FhirRow,
  type SafetyPanelView,
} from "./fhir-adapter";
import type { ChartDoc, PatientIdentity } from "./chart-search";

export type SafetyPanelSeed = {
  who: PatientIdentity;
  dob: string | null;
  docs: ChartDoc[];
  chiefComplaint: { text: string; source: string | null } | null;
  panel: SafetyPanelView;
};

const PANEL_TYPES = [
  "Patient",
  "Encounter",
  "Condition",
  "MedicationRequest",
  "MedicationStatement",
  "AllergyIntolerance",
  "Observation",
  "Procedure",
  "DocumentReference",
];

type Json = Record<string, unknown>;

function mrnsOf(patient: Json | null, fallback: string): string[] {
  const out = new Set<string>();
  const ids = Array.isArray(patient?.identifier) ? (patient!.identifier as Json[]) : [];
  for (const i of ids) {
    const type = i.type as Json | undefined;
    const codings = Array.isArray(type?.coding) ? (type!.coding as Json[]) : [];
    const isMr = codings.some((c) => c.code === "MR") || /medical record/i.test(String(type?.text ?? ""));
    if (isMr && typeof i.value === "string") out.add(i.value);
  }
  for (const i of ids) {
    const type = i.type as Json | undefined;
    const codings = Array.isArray(type?.coding) ? (type!.coding as Json[]) : [];
    const isSsn = codings.some((c) => c.code === "SS") || /ssn|social security/i.test(String(i.system ?? ""));
    if (!isSsn && typeof i.value === "string") out.add(i.value);
  }
  if (fallback) out.add(fallback);
  return [...out];
}

export function complaintLabel(c: ReturnType<typeof chiefComplaintFromEncounters>): { text: string; source: string | null } | null {
  if (!c) return null;
  const when = c.encounterDate ? ` ${c.encounterDate}` : "";
  return { text: c.text, source: `Encounter${c.encounterId ? `/${c.encounterId}` : ""} (${c.basis}${when}) · ${c.field}` };
}

function decode(data: unknown): string {
  if (typeof data !== "string" || !data) return "";
  try {
    return Buffer.from(data, "base64").toString("utf8");
  } catch {
    return "";
  }
}

/**
 * Synthea encounters often carry no reasonCode. When the chosen encounter (active, else today's, else latest)
 * has none, read the "Chief Complaint" section of a clinical note written for that same encounter.
 * Notes from other encounters are never used.
 */
export function complaintFromEncounterNote(
  rows: readonly FhirRow[],
  encounters: readonly (EncounterLike & { id?: string })[],
  today: string,
): { text: string; source: string | null } | null {
  const chosen = chosenEncounter(encounters, today)?.encounter;
  if (!chosen?.id) return null;
  for (const row of rows) {
    if (row.resourceType !== "DocumentReference") continue;
    const r = (row.mapped ?? row.resource) as Json | null;
    if (!r) continue;
    const ctx = r.context as Json | undefined;
    const refs = Array.isArray(ctx?.encounter) ? (ctx!.encounter as Json[]) : [];
    if (!refs.some((e) => typeof e.reference === "string" && e.reference.endsWith(`Encounter/${chosen.id}`))) continue;
    const content = Array.isArray(r.content) ? (r.content as Json[]) : [];
    const text = decode((content[0]?.attachment as Json | undefined)?.data);
    const m = /#+\s*Chief Complaint\s*\n([\s\S]*?)(?:\n\s*#|$)/i.exec(text);
    if (!m?.[1]) continue;
    const cc = m[1]
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*[-*]\s*/, "").trim())
      .filter(Boolean)
      .join("; ");
    if (!cc || /^no complaints?\.?$/i.test(cc)) continue;
    return { text: cc, source: `DocumentReference/${row.fhirId} Chief Complaint (encounter ${chosen.id} has no reasonCode)` };
  }
  return null;
}

export async function loadSafetyPanelSeeds(db: Db, today = new Date().toISOString().slice(0, 10)): Promise<Record<string, SafetyPanelSeed>> {
  const patients = await db.patient.findMany({
    where: { sourceSystem: { not: "stress-test" } },
    orderBy: { displayName: "asc" },
    select: {
      id: true,
      displayName: true,
      sourcePatientId: true,
      birthDate: true,
      canonicalResources: {
        where: { duplicateOfId: null, resourceType: { in: PANEL_TYPES } },
        select: { resourceType: true, fhirId: true, resource: true, mapped: true },
      },
    },
  });
  const out: Record<string, SafetyPanelSeed> = {};
  for (const p of patients) {
    const rows = p.canonicalResources as FhirRow[];
    const patientRes = rows.find((r) => r.resourceType === "Patient");
    const patientJson = ((patientRes?.mapped ?? patientRes?.resource) as Json | undefined) ?? null;
    const dob = p.birthDate ? p.birthDate.toISOString().slice(0, 10) : typeof patientJson?.birthDate === "string" ? patientJson.birthDate : null;
    const who: PatientIdentity = {
      name: p.displayName ?? "Synthetic Patient",
      dob: dob ?? "",
      mrns: mrnsOf(patientJson, p.sourcePatientId),
    };
    const encounters = rows
      .filter((r) => r.resourceType === "Encounter")
      .map((r) => ({ ...(((r.mapped ?? r.resource) as EncounterLike) ?? {}), id: r.fhirId }));
    let chiefComplaint = complaintLabel(chiefComplaintFromEncounters(encounters, today));
    if (!chiefComplaint) chiefComplaint = complaintFromEncounterNote(rows, encounters, today);
    const docs = chartDocsFromFhir({ who, dob, resources: rows.filter((r) => r.resourceType !== "Patient" && r.resourceType !== "Encounter") });
    out[p.id] = { who, dob, docs, chiefComplaint, panel: buildSafetyPanelView(docs, who, chiefComplaint) };
  }
  return out;
}
