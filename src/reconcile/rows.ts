// Reconcile row views: one canonical row (the mapped copy) reduced to what the side-by-side view, the rules and the
// model need. Pure; JSON-safe, so the same objects are stored on reconciliation_items and sent (aliased) to the model.
import type { SourceFormat } from "@/mapping/dedupe";
import { localTerminology } from "@/mapping/terminology";

export const RECONCILE_TYPES = [
  "Condition",
  "MedicationRequest",
  "MedicationStatement",
  "AllergyIntolerance",
  "Immunization",
  "DocumentReference",
] as const;
export type ReconcileType = (typeof RECONCILE_TYPES)[number];
export type Side = "current" | "incoming";
export type Family = "condition" | "medication" | "allergy" | "immunization" | "note";
export const FAMILY: Record<ReconcileType, Family> = {
  Condition: "condition",
  MedicationRequest: "medication",
  MedicationStatement: "medication",
  AllergyIntolerance: "allergy",
  Immunization: "immunization",
  DocumentReference: "note",
};

/** A canonical row as loaded for reconcile, from the database or an eval case. */
export interface SourceRow {
  id: string;
  resourceType: ReconcileType;
  format: SourceFormat;
  /**
   * Set by a SMART run so a FHIR chart from another EHR is incoming, not a second current chart.
   * Unset rows keep the Synthea split: FHIR_BUNDLE is current, C-CDA is incoming.
   */
  side?: Side;
  duplicateOfId: string | null;
  /** Primary code after mapping (medicationReference resolved). */
  codeSystem: string | null;
  code: string | null;
  /** The mapped copy. */
  resource: Record<string, unknown>;
}

export interface ReconRow {
  id: string;
  side: Side;
  resourceType: ReconcileType;
  family: Family;
  duplicateOfId: string | null;
  codeSystem: string | null;
  code: string | null;
  /** Every coding on the resource's code, for crosswalk duplicate checks. */
  codings: { system: string; code: string }[];
  display: string;
  /** clinicalStatus (Condition, AllergyIntolerance) or status (medications). */
  status: string | null;
  /** Clinical start: onset, authoredOn or effective start. */
  start: string | null;
  /** Abatement or effective end. */
  end: string | null;
  recorded: string | null;
  dose: string | null;
  asNeeded: boolean | null;
  dosageText: string | null;
  criticality: string | null;
  reactions: { manifestation: string; severity: string | null }[];
  /** A current-chart row whose status was re-evaluated at the cutoff because it changed after it. */
  asOfCutoff: boolean;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const firstCode = (cc: unknown) => str(obj(arr(obj(cc)?.coding)[0])?.code);

function codingsOf(cc: unknown): { system: string; code: string; display: string | null }[] {
  return arr(obj(cc)?.coding).flatMap((c) => {
    const system = str(obj(c)?.system);
    const code = str(obj(c)?.code);
    return system && code ? [{ system, code, display: str(obj(c)?.display) }] : [];
  });
}

/** Codeable concept, or the drug name Epic puts on medicationReference when the Medication was not copied across. */
function medicationName(r: Obj): unknown {
  const cc = r.medicationCodeableConcept;
  if (codingsOf(cc).length || str(obj(cc)?.text)) return cc;
  const ref = obj(r.medicationReference);
  const reference = str(ref?.reference);
  if (reference?.startsWith("#")) {
    const id = reference.slice(1);
    const med = arr(r.contained).map(obj).find((c) => c?.resourceType === "Medication" && c.id === id);
    if (med && (codingsOf(med.code).length || str(obj(med.code)?.text))) return med.code;
  }
  if (str(ref?.display)) return { text: ref?.display };
  return cc;
}

function displayOf(cc: unknown, system: string | null, code: string | null): string {
  const codings = codingsOf(cc);
  const primary = codings.find((c) => c.system === system && c.code === code) ?? codings[0];
  const lookup = system && code ? localTerminology.lookup(system, code) : null;
  return (
    primary?.display ??
    str(obj(cc)?.text) ??
    (lookup?.status === "known" ? lookup.display : null) ??
    (code ? `code ${code}` : "(no code or text)")
  );
}

function doseOf(dosage: unknown) {
  const d = obj(arr(dosage)[0]);
  const q = obj(obj(arr(d?.doseAndRate)[0])?.doseQuantity);
  const value = q?.value;
  return {
    dose:
      typeof value === "number"
        ? [String(value), str(q?.unit) ?? str(q?.code)].filter(Boolean).join(" ")
        : null,
    asNeeded: typeof d?.asNeededBoolean === "boolean" ? d.asNeededBoolean : null,
    dosageText: str(d?.text),
  };
}

export function toReconRow(row: SourceRow, side: Side): ReconRow {
  const r = row.resource;
  const base = {
    id: row.id,
    side,
    resourceType: row.resourceType,
    family: FAMILY[row.resourceType],
    duplicateOfId: row.duplicateOfId,
    codeSystem: row.codeSystem,
    code: row.code,
    status: null,
    start: null,
    end: null,
    recorded: null,
    dose: null,
    asNeeded: null,
    dosageText: null,
    criticality: null,
    reactions: [],
    asOfCutoff: false,
  };
  switch (row.resourceType) {
    case "Condition":
      return {
        ...base,
        codings: codingsOf(r.code).map(({ system, code }) => ({ system, code })),
        display: displayOf(r.code, row.codeSystem, row.code),
        status: firstCode(r.clinicalStatus),
        start: str(r.onsetDateTime) ?? str(obj(r.onsetPeriod)?.start) ?? str(r.recordedDate),
        end: str(r.abatementDateTime) ?? str(obj(r.abatementPeriod)?.end),
        recorded: str(r.recordedDate),
      };
    case "MedicationRequest":
    case "MedicationStatement": {
      const isRequest = row.resourceType === "MedicationRequest";
      const cc = medicationName(r);
      return {
        ...base,
        ...doseOf(isRequest ? r.dosageInstruction : r.dosage),
        codings: codingsOf(cc).map(({ system, code }) => ({ system, code })),
        display: displayOf(cc, row.codeSystem, row.code),
        status: str(r.status),
        start: isRequest
          ? str(r.authoredOn)
          : (str(obj(r.effectivePeriod)?.start) ?? str(r.effectiveDateTime) ?? str(r.dateAsserted)),
        end: isRequest ? null : str(obj(r.effectivePeriod)?.end),
        recorded: isRequest ? str(r.authoredOn) : str(r.dateAsserted),
      };
    }
    case "Immunization":
      return {
        ...base,
        codings: codingsOf(r.vaccineCode).map(({ system, code }) => ({ system, code })),
        display: displayOf(r.vaccineCode, row.codeSystem, row.code),
        status: str(r.status),
        start: str(r.occurrenceDateTime) ?? str(r.occurrenceString),
        recorded: str(r.recorded),
      };
    case "DocumentReference":
      return {
        ...base,
        codings: codingsOf(r.type).map(({ system, code }) => ({ system, code })),
        display: displayOf(r.type, row.codeSystem, row.code) || str(r.description) || "Clinical note",
        status: str(r.status),
        start: str(r.date),
        recorded: str(r.date),
      };
    case "AllergyIntolerance":
      return {
        ...base,
        codings: codingsOf(r.code).map(({ system, code }) => ({ system, code })),
        display: displayOf(r.code, row.codeSystem, row.code),
        status: firstCode(r.clinicalStatus),
        start: str(r.onsetDateTime) ?? str(obj(r.onsetPeriod)?.start),
        recorded: str(r.recordedDate),
        criticality: str(r.criticality),
        reactions: arr(r.reaction).map((x) => {
          const m = obj(arr(obj(x)?.manifestation)[0]);
          return {
            manifestation: str(m?.text) ?? codingsOf(m)[0]?.display ?? "(unspecified)",
            severity: str(obj(x)?.severity),
          };
        }),
      };
  }
}

export const ts = (iso: string | null): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};
export const day = (iso: string | null): string | null => {
  const t = ts(iso);
  return t === null ? null : new Date(t).toISOString().slice(0, 10);
};

/** Default cutoff: twelve months before the patient's latest encounter. */
export function defaultCutoff(lastEncounter: Date): Date {
  const d = new Date(lastEncounter);
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  return d;
}

const CONDITION_ACTIVE = new Set(["active", "recurrence", "relapse"]);
export const isActive = (row: ReconRow): boolean => {
  if (row.family === "condition" || row.family === "allergy") return CONDITION_ACTIVE.has(row.status ?? "");
  if (row.family === "immunization") return row.status === "completed";
  if (row.family === "note") return row.status === "current" || row.status === null;
  return row.status === "active" || row.status === "on-hold" || row.status === "intended";
};

const STOPPED = new Set(["stopped", "completed", "inactive", "resolved", "cancelled", "entered-in-error", "not-done", "superseded"]);

/** A chart fact that is no longer in force: a stopped med, a resolved problem, a refused immunization, a superseded note. */
export function isDiscontinued(row: ReconRow): boolean {
  if (!row.status || isActive(row)) return false;
  if (row.family === "immunization") return row.status === "not-done" || row.status === "entered-in-error";
  if (row.family === "note") return row.status === "superseded" || row.status === "entered-in-error";
  return STOPPED.has(row.status);
}

/**
 * The current chart as it stood at the cutoff: rows asserted after it are left out (they arrive as incoming), and a
 * condition that abated after the cutoff is shown active with no abatement. Rows with no date are kept.
 */
export function currentAsOf(rows: ReconRow[], cutoff: Date): ReconRow[] {
  const limit = cutoff.getTime();
  return rows.flatMap((row) => {
    const asserted = ts(row.start) ?? ts(row.recorded);
    if (asserted !== null && asserted > limit) return [];
    const end = ts(row.end);
    if (row.family === "condition" && end !== null && end > limit)
      return [{ ...row, status: "active", end: null, asOfCutoff: true }];
    return [row];
  });
}
