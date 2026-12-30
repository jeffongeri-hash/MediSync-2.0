// Safety panel for the synthetic specialty snapshot patients (Chest Pain, Elderly Fall, OB/GYN, Pediatrics).
// Their charts are the snapshot evidence (FHIR resources + scanned OCR pages). The snapshot has no FHIR
// Encounter, so today's complaint is the snapshot's documented presentation. Synthetic data only.
import type { SnapshotEvidence, SnapshotPatient } from "@/lib/clinical-snapshot";
import { buildSafetyPanelView, chartDocsFromFhir, docsFromOcrPages, type FhirRow, type SafetyPanelView } from "./fhir-adapter";
import type { ChartDoc } from "./chart-search";

export type SpecialtyPanelSource = {
  patient: SnapshotPatient;
  evidence: readonly SnapshotEvidence[];
};

export function specialtySafetyPanel(s: SpecialtyPanelSource): SafetyPanelView {
  const who = { name: s.patient.name, dob: "", mrns: [s.patient.mrn] };
  const rows: FhirRow[] = [];
  const ocrDocs: ChartDoc[] = [];
  const seen = new Set<string>();
  for (const e of s.evidence) {
    const p = e.provenance;
    if (p.kind === "fhir") {
      const key = p.resourceType + "/" + p.fhirId;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        rows.push({ resourceType: p.resourceType, fhirId: p.fhirId, resource: JSON.parse(p.snippet) });
      } catch {
        // truncated snippet: skip rather than guess
      }
    } else {
      const key = p.filename + "/" + p.page;
      if (seen.has(key)) continue;
      seen.add(key);
      const date = /(\d{4}-\d{2}-\d{2})/.exec(p.filename)?.[1] ?? "0000-00-00";
      ocrDocs.push(docsFromOcrPages("OCR/" + p.filename, "Scanned document (OCR)", date, [{ page: p.page, lines: p.pageLines }]));
    }
  }
  const docs = [...chartDocsFromFhir({ who, dob: null, resources: rows }), ...ocrDocs];
  return buildSafetyPanelView(docs, who, {
    text: s.patient.presentation,
    source: "Snapshot presentation (no FHIR Encounter in snapshot)",
  });
}

/**
 * Panel pinned by the /demo and /sidebar workspaces, plus the source the chat must send so the
 * server's hard-routed answer is built from exactly the same records.
 */
export function workspaceSafetyPanel(input: {
  live: boolean;
  seed: { panel: SafetyPanelView } | undefined;
  snapshot: SpecialtyPanelSource;
}): { panel: SafetyPanelView; source: "chart" | "specialty" } {
  if (input.live && input.seed) return { panel: input.seed.panel, source: "chart" };
  return { panel: specialtySafetyPanel(input.snapshot), source: "specialty" };
}

/** Exact match of a live snapshot patient to its chart context; never falls back to another patient. */
export function matchWorkspaceContext<T extends { patientId: string; displayName: string }>(
  contexts: readonly T[],
  patient: { key: string; name: string } | null,
): T | null {
  if (!patient) return null;
  return (
    contexts.find((c) => c.patientId === patient.key) ??
    contexts.find((c) => c.displayName === patient.name) ??
    null
  );
}
