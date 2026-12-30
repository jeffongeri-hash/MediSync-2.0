// Regression: the hard-routed medication-conflict answer must agree with the panel pinned by the
// /demo and /sidebar workspaces (Postgres seed for live charts), on JSON and SSE. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { POST } from "../../../app/api/sidebar-chat/route";
import { createSseParser } from "../clinical-stream";
import type { PatientClinicalContext } from "../clinical-chart";
import { buildAllSpecialtySnapshots } from "../clinical-snapshot";
import { buildSafetyPanelView, chartDocsFromFhir } from "./fhir-adapter";
import { registerSafetyPanelLoader, registerLiveSpecialtyLookup, safetyPanelForRequest } from "./hard-route";
import { registerServerSafetyPanelSources } from "./hard-route-server";
import { matchWorkspaceContext, workspaceSafetyPanel } from "./specialty";

const who = { name: "Edythe Test", dob: "1965-01-02", mrns: ["2D0715EF"] };
const med = (fhirId: string, text: string) => ({
  resourceType: "MedicationRequest",
  fhirId,
  resource: { status: "active", authoredOn: "2026-02-01", medicationCodeableConcept: { text } },
});
const docs = chartDocsFromFhir({
  who,
  dob: who.dob,
  resources: [
    med("m1", "lisinopril 20 MG Oral Tablet"),
    med("m2", "lisinopril 10 MG Oral Tablet"),
    med("m3", "losartan potassium 50 MG Oral Tablet"),
  ],
});
const chiefComplaint = { text: "Chest pain", source: "Encounter/e1" };
const seed = { who, docs, chiefComplaint, panel: buildSafetyPanelView(docs, who, chiefComplaint) };

// The request context deliberately carries no medications: only the Postgres seed knows the conflicts.
const context: PatientClinicalContext = {
  patientId: "edythe",
  displayName: who.name,
  mrn: "2D0715EF",
  birthDate: who.dob,
  gender: "female",
  sourceSystem: "synthea",
  targetLabel: "OpenEMR 7",
  items: [],
};
const snapshot = buildAllSpecialtySnapshots()["chest-pain"];
const pinned = workspaceSafetyPanel({ live: true, seed, snapshot });

const body = {
  question: "Are there any medication conflicts across EHRs?",
  action: "conflicts",
  context,
  snapshot: "chest-pain",
  liveSnapshot: true,
  snapshotPatient: who.name,
  safetyPanelSource: pinned.source,
};
const req = (b: unknown) =>
  new Request("http://localhost/api/sidebar-chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(b),
  }) as unknown as NextRequest;

type Answer = { answer: string; view: { headline: string; rows: { title: string }[] }; safetyPanel: { basis: string; aiUsed: boolean } };

function expectParity(a: Answer) {
  const expected = pinned.panel.medications.conflicts;
  expect(expected.length).toBeGreaterThanOrEqual(2);
  expect(a.safetyPanel.basis).toBe("postgres");
  expect(a.safetyPanel.aiUsed).toBe(false);
  expect(a.view.headline).toBe(`Medication conflicts: ${expected.length} flagged`);
  expect(a.view.rows.map((r) => r.title)).toEqual(expected.map((c) => c.drug));
  expect(a.answer).toContain("ACE inhibitor + ARB");
  expect(a.answer).toContain("lisinopril 20 MG Oral Tablet");
  expect(a.answer).toContain("losartan potassium 50 MG Oral Tablet");
}

beforeEach(() => {
  vi.stubEnv("DEMO_MODE", "1");
  registerServerSafetyPanelSources();
  registerSafetyPanelLoader(async (id) => (id === context.patientId ? seed : null));
  registerLiveSpecialtyLookup(async () => snapshot);
});
afterEach(() => {
  registerSafetyPanelLoader(null);
  registerLiveSpecialtyLookup(null);
  vi.unstubAllEnvs();
});

describe("workspace safety panel parity", () => {
  it("pins the Postgres seed for a live chart and the snapshot otherwise", () => {
    expect(pinned.source).toBe("chart");
    expect(workspaceSafetyPanel({ live: false, seed, snapshot }).source).toBe("specialty");
    expect(workspaceSafetyPanel({ live: true, seed: undefined, snapshot }).source).toBe("specialty");
  });

  it("matches the live patient exactly and never borrows another chart", () => {
    expect(matchWorkspaceContext([context], { key: "edythe", name: "x" })).toBe(context);
    expect(matchWorkspaceContext([context], { key: "other", name: who.name })).toBe(context);
    expect(matchWorkspaceContext([context], { key: "other", name: "Someone Else" })).toBeNull();
    expect(matchWorkspaceContext([context], null)).toBeNull();
  });

  it("server rebuilds the same panel the workspace pins", async () => {
    const { panel } = await safetyPanelForRequest(body);
    expect(panel).toEqual(pinned.panel);
  });

  it("JSON: medication conflicts match the pinned panel", async () => {
    const res = await POST(req(body));
    expectParity((await res.json()) as Answer);
  });

  it("SSE: medication conflicts match the pinned panel", async () => {
    const res = await POST(req({ ...body, stream: true }));
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    const events: { event: string; data: unknown }[] = [];
    const p = createSseParser((event, data) => events.push({ event, data }));
    p.push(await res.text());
    p.end();
    expect(events.map((e) => e.event)).toEqual(["meta", "delta", "done"]);
    expect((events[1]!.data as { text: string }).text).toContain("ACE inhibitor + ARB");
    expectParity(events[2]!.data as Answer);
  });

  it("specialty-sourced requests keep the snapshot panel", async () => {
    const { basis } = await safetyPanelForRequest({ ...body, safetyPanelSource: "specialty" });
    expect(basis).toBe("specialty-snapshot");
  });
});
