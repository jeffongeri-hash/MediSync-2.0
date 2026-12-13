// Cross-vendor translation. A resource is retargeted onto the destination patient, vendor extensions are
// removed, and clinical codes are rewritten onto SNOMED, ICD-10-CM, RxNorm, LOINC, or CVX. Epic and
// Oracle package builds do not call this: they keep retarget() so live sandbox writes stay unchanged.
import { normalizeSystem, SYSTEM } from "@/mapping/systems";
import { retarget, type ChartContext, type Json } from "@/ehr/shape";

export const CANONICAL_SYSTEMS = [
  SYSTEM.SNOMED,
  SYSTEM.ICD10CM,
  SYSTEM.RXNORM,
  SYSTEM.LOINC,
  SYSTEM.CVX,
] as const;

export type CodeFamily = "snomed" | "icd10" | "rxnorm" | "loinc" | "cvx" | "other";

export type ClinicalCode = {
  system: CodeFamily;
  uri: string;
  code: string;
  display?: string;
};

export type NormalizedResource = {
  resourceType: string;
  /** Retargeted, extension-free resource. Codes are still the source's until emit(). */
  resource: Json;
  codes: ClinicalCode[];
  strippedExtensions: string[];
};

const ICD10_URIS = new Set<string>([SYSTEM.ICD10CM, "http://hl7.org/fhir/sid/icd-10"]);

const CANONICAL_URI: Partial<Record<CodeFamily, string>> = {
  snomed: SYSTEM.SNOMED,
  icd10: SYSTEM.ICD10CM,
  rxnorm: SYSTEM.RXNORM,
  loinc: SYSTEM.LOINC,
  cvx: SYSTEM.CVX,
};

export function codeFamily(system: string): CodeFamily {
  const uri = normalizeSystem(system);
  if (uri === SYSTEM.SNOMED) return "snomed";
  if (ICD10_URIS.has(uri) || ICD10_URIS.has(system)) return "icd10";
  if (uri === SYSTEM.RXNORM) return "rxnorm";
  if (uri === SYSTEM.LOINC) return "loinc";
  if (uri === SYSTEM.CVX) return "cvx";
  return "other";
}

/** Drops `extension` and `modifierExtension` anywhere in the tree and records their urls. */
export function stripExtensions(node: unknown): { value: unknown; urls: string[] } {
  const urls: string[] = [];
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value !== "object" || value === null) return value;
    const o = value as Json;
    const next: Json = {};
    for (const [key, child] of Object.entries(o)) {
      if ((key === "extension" || key === "modifierExtension") && Array.isArray(child)) {
        for (const item of child) {
          if (item && typeof item === "object" && typeof (item as Json).url === "string")
            urls.push((item as Json).url as string);
        }
        continue;
      }
      next[key] = walk(child);
    }
    return next;
  };
  return { value: walk(node), urls };
}

export function collectCodes(node: unknown): ClinicalCode[] {
  const out: ClinicalCode[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    const o = value as Json;
    if (Array.isArray(o.coding) && (typeof o.text === "string" || o.coding.length > 0)) {
      for (const coding of o.coding) {
        if (typeof coding !== "object" || coding === null) continue;
        const row = coding as Json;
        if (typeof row.system !== "string" || typeof row.code !== "string" || !row.code) continue;
        const code: ClinicalCode = {
          system: codeFamily(row.system),
          uri: normalizeSystem(row.system),
          code: row.code,
        };
        if (typeof row.display === "string" && row.display) code.display = row.display;
        out.push(code);
      }
    }
    for (const child of Object.values(o)) walk(child);
  };
  walk(node);
  return out;
}

/**
 * Internal model: patient references point at `patientRef`, id and meta are gone, extensions are gone,
 * and every coding is classified. The resource still carries the source's coding systems.
 */
export function toNormalized(
  resource: Json,
  patientRef: string,
  keepId?: string,
  chart?: ChartContext,
): NormalizedResource {
  const pointed = retarget(resource, patientRef, keepId, chart);
  const stripped = stripExtensions(pointed);
  const body = stripped.value as Json;
  return {
    resourceType: typeof body.resourceType === "string" ? body.resourceType : "Resource",
    resource: body,
    codes: collectCodes(body),
    strippedExtensions: stripped.urls,
  };
}

function isConcept(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Keeps codings in `systems` and rewrites them to the canonical URI. Dropped codes become text. */
export function filterConcept(value: unknown, systems: readonly string[]): unknown {
  if (!isConcept(value) || !Array.isArray(value.coding)) return value;
  const kept: Json[] = [];
  let text = typeof value.text === "string" ? value.text : "";
  for (const coding of value.coding) {
    if (
      !isConcept(coding) ||
      typeof coding.system !== "string" ||
      typeof coding.code !== "string"
    ) {
      if (isConcept(coding)) kept.push(coding);
      continue;
    }
    const family = codeFamily(coding.system);
    const canonical = CANONICAL_URI[family];
    if (!canonical || !systems.includes(canonical)) {
      if (!text)
        text = typeof coding.display === "string" && coding.display ? coding.display : coding.code;
      continue;
    }
    const row: Json = { system: canonical, code: coding.code };
    if (typeof coding.display === "string" && coding.display) row.display = coding.display;
    kept.push(row);
  }
  const next: Json = { ...value };
  if (kept.length) next.coding = kept;
  else delete next.coding;
  if (text) next.text = text;
  return next;
}

function mapManifestations(value: unknown, systems: readonly string[]): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((item) => {
    if (!isConcept(item) || !Array.isArray(item.manifestation)) return item;
    return { ...item, manifestation: item.manifestation.map((m) => filterConcept(m, systems)) };
  });
}

/** Filters the clinical code fields only. Status and category codings are left alone. */
export function filterClinicalCodes(resource: Json, systems: readonly string[]): Json {
  const out: Json = { ...resource };
  const type = out.resourceType;
  if (type === "Condition" || type === "AllergyIntolerance" || type === "Observation") {
    if (out.code) out.code = filterConcept(out.code, systems) as Json;
  }
  if (type === "AllergyIntolerance" && out.reaction != null)
    out.reaction = mapManifestations(out.reaction, systems);
  if (type === "MedicationRequest" || type === "MedicationStatement") {
    if (out.medicationCodeableConcept)
      out.medicationCodeableConcept = filterConcept(out.medicationCodeableConcept, systems) as Json;
  }
  if (type === "Immunization" && out.vaccineCode)
    out.vaccineCode = filterConcept(out.vaccineCode, systems) as Json;
  return out;
}

export function emit(normalized: NormalizedResource, systems: readonly string[] | undefined): Json {
  if (!systems) return normalized.resource;
  return filterClinicalCodes(normalized.resource, systems);
}

/** Retarget, strip extensions, and keep only `systems` on clinical code fields. */
export function translateResource(
  resource: Json,
  systems: readonly string[] | undefined,
  patientRef: string,
  keepId?: string,
  chart?: ChartContext,
): NormalizedResource {
  const normalized = toNormalized(resource, patientRef, keepId, chart);
  return { ...normalized, resource: emit(normalized, systems) };
}
