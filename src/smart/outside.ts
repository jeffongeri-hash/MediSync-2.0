// Which stored patients can be the outside chart on a SMART launch, and how the picker names them.
import { SYNTHEA_SOURCE } from "@/ingest/seed";
import type { SourceFormat } from "@/mapping/dedupe";

export const OUTSIDE_FORMATS = [
  "CCDA",
  "FHIR_BUNDLE",
  "FHIR_NDJSON",
] as const satisfies readonly SourceFormat[];

export type OutsideChart = {
  id: string;
  sourceSystem: string;
  formats: readonly string[];
};

/** A patient other than the one just launched, who has a C-CDA or a FHIR chart stored here. */
export function isOutsideChart(patient: OutsideChart, launchedPatientId: string): boolean {
  if (patient.id === launchedPatientId) return false;
  return patient.formats.some((f) => (OUTSIDE_FORMATS as readonly string[]).includes(f));
}

/** Short source shown in the picker: "Epic sandbox", "synthetic C-CDA", "uploaded FHIR". */
export function outsideSourceLabel(
  patient: Pick<OutsideChart, "sourceSystem" | "formats">,
): string {
  const system = patient.sourceSystem;
  if (system === SYNTHEA_SOURCE) return "synthetic C-CDA";
  if (system === "epic-sandbox" || system.includes("fhir.epic.com")) return "Epic sandbox";
  if (system === "oracle-sandbox" || system.includes("cerner.com")) return "Oracle Health sandbox";
  if (
    system === "ecw-sandbox" ||
    system.includes("eclinicalworks.com") ||
    system.includes("healow.com")
  )
    return "eClinicalWorks";
  if (
    system === "veradigm-sandbox" ||
    system.includes("allscripts.com") ||
    system.includes("veradigm.com")
  )
    return "Veradigm";
  if (system.startsWith("upload-")) {
    if (patient.formats.includes("CCDA")) return "uploaded C-CDA";
    if (patient.formats.includes("FHIR_NDJSON")) return "uploaded NDJSON";
    return "uploaded FHIR";
  }
  if (system.startsWith("smart:")) return system.slice("smart:".length);
  return system;
}

export function outsideOptionLabel(
  patient: OutsideChart & { displayName: string | null },
  samePerson: boolean,
): string {
  const name = patient.displayName?.trim() || patient.id;
  const source = outsideSourceLabel(patient);
  return samePerson ? `${name} (${source}, same name and birth date)` : `${name} (${source})`;
}
