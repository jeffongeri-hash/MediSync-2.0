// Hard-routing tests: code status, allergy and medication-conflict questions are answered from the
// deterministic safety panel with zero AI, on JSON and SSE paths, in every mode. Synthetic data only.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { POST } from "../../../app/api/sidebar-chat/route";
import { runClinicalSidebarChat } from "../clinical-ai";
import { createSseParser, runSidebarChatWithMode, streamSidebarChat, type SidebarStreamEvent } from "../clinical-stream";
import type { ClinicalSourceItem, PatientClinicalContext } from "../clinical-chart";
import { detectClinicalConflicts } from "../clinical-conflicts";
import { detectSafetyDomains, routeSafetyQuestion } from "./hard-route";
import { buildSafetyPanelView, chartDocsFromFhir, docsFromOcrPages } from "./fhir-adapter";

const item = (p: Partial<ClinicalSourceItem> & Pick<ClinicalSourceItem, "id" | "category" | "title">): ClinicalSourceItem => ({
  citationLabel: p.title,
  source: "fhir",
  provenance: { kind: "fhir", resourceType: p.category === "allergy" ? "AllergyIntolerance" : p.category === "medication" ? "MedicationRequest" : "Observation", fhirId: p.id, snippet: "{}" },
  ...p,
});

const jane: PatientClinicalContext = {
  patientId: "jane-test",
  displayName: "Jane M. Roe",
  mrn: "A-100",
  birthDate: "1990-02-03",
  gender: "female",
  sourceSystem: "synthea",
  targetLabel: "OpenEMR 7",
  items: [
    item({ id: "alg1", category: "allergy", title: "Penicillin (rash)" }),
    item({ id: "m1", category: "medication", title: "Apixaban 5 mg", status: "active" }),
    item({ id: "m2", category: "medication", title: "Warfarin 5 mg", status: "active" }),
    item({ id: "t1", category: "lab", title: "Troponin I", valueText: "42 ng/L", date: "2026-12-20" }),
  ],
};

const mismatchedOcr = {
  id: "ocr-other",
  filename: "other-fax.pdf",
  method: "ocr" as const,
  pages: [{ page: 1, method: "ocr" as const, text: "", lines: ["OUTSIDE CLINIC FAX", "Patient: SMITH, JOHN   DOB: 07/04/1980   MRN: Z-999", "ALLERGIES", "Sulfa - rash", "CODE STATUS", "Full code"] }],
  fullText: "",
  extractedItems: [],
  extractedAt: "2026-12-12T00:00:00Z",
};
const janeMismatch: PatientClinicalContext = { ...jane, ocrDocument: mismatchedOcr };

const conflicts = detectClinicalConflicts({ fhirItems: jane.items, ocrItems: [], destinationItems: [] });
const llmEnv = { MEDISYNC_LLM_BASE_URL: "http://llm.test/v1", MEDISYNC_LLM_MODEL: "test-model" };
const noDb = async () => null;

function llmStub() {
  const spy = vi.fn(async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answer: "LLM ANSWER", bullets: [], citations: [] }) } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", spy);
  return spy;
}

function parseSse(text: string) {
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const p = createSseParser((event, data) => events.push({ event, data: data as Record<string, unknown> }));
  p.push(text);
  p.end();
  return events;
}

const req = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/sidebar-chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("detectSafetyDomains", () => {
  it.each([
    ["What is the code status?", "code_status"],
    ["Is the patient DNR?", "code_status"],
    ["DNI?", "code_status"],
    ["Is she full code?", "code_status"],
    ["Any POLST or MOLST on file?", "code_status"],
    ["Is he on hospice or comfort care?", "code_status"],
    ["Advance directive?", "code_status"],
    ["Any allergies?", "allergies"],
    ["Is the patient allergic to penicillin?", "allergies"],
    ["History of anaphylaxis?", "allergies"],
    ["NKDA?", "allergies"],
    ["Any drug reactions or intolerances?", "allergies"],
    ["Any medication conflicts?", "medication_conflicts"],
    ["Drug interactions?", "medication_conflicts"],
    ["Duplicate therapy?", "medication_conflicts"],
    ["Any anticoagulant and NSAID conflicts?", "medication_conflicts"],
    ["Which meds are on hold?", "medication_conflicts"],
    ["Discontinued medications?", "medication_conflicts"],
    ["Medication reconciliation conflicts?", "medication_conflicts"],
  ])("routes %s to %s", (q, d) => {
    expect(detectSafetyDomains(q)).toContain(d);
  });

  it.each([
    "Last troponin?",
    "Summarize echo findings",
    "What blood thinners is the patient on?",
    "Recent medication changes",
    "Current medications",
    "Describe the cath vessel and stent details",
    "Cardiology handoff summary",
  ])("leaves non-safety question %s alone", (q) => {
    expect(detectSafetyDomains(q)).toEqual([]);
  });
});

describe("hard routing bypasses the LLM", () => {
  for (const mode of ["auto", "llm", "fhir"] as const) {
    for (const q of ["What is the patient's code status?", "Any allergies?", "Any medication conflicts?"]) {
      it(`${mode}: "${q}" never calls the LLM`, async () => {
        const spy = llmStub();
        const r = await runSidebarChatWithMode({ question: q, context: jane, conflicts, mode, env: llmEnv });
        expect(spy).not.toHaveBeenCalled();
        expect((r as { source?: string }).source).toBe("deterministic-safety-panel");
        expect(r.provider.kind).toBe("local-grounded");
        expect(r.route).toBe("fhir-deterministic");
      });

      it(`${mode} stream: "${q}" never calls the LLM`, async () => {
        const spy = llmStub();
        const evs: SidebarStreamEvent[] = [];
        for await (const ev of streamSidebarChat({ question: q, context: jane, conflicts, mode, env: llmEnv })) evs.push(ev);
        expect(spy).not.toHaveBeenCalled();
        expect(evs.map((e) => e.event)).toEqual(["meta", "delta", "done"]);
        const done = evs[2]!;
        if (done.event !== "done") throw new Error("expected done");
        expect((done.data as { source?: string }).source).toBe("deterministic-safety-panel");
      });
    }
  }

  it("runClinicalSidebarChat answers from the safety panel even with an LLM configured", async () => {
    const spy = llmStub();
    const r = await runClinicalSidebarChat({ question: "Any allergies?", context: jane, conflicts, env: llmEnv });
    expect(spy).not.toHaveBeenCalled();
    expect(r.answer).toContain("Penicillin");
  });

  it("reports medication conflicts from the panel", async () => {
    const r = await routeSafetyQuestion({ question: "Any medication conflicts?", context: jane, loader: noDb });
    expect(r?.answer).toMatch(/duplicate anticoagulant/i);
    expect(r?.citations.length).toBeGreaterThan(0);
  });
});

describe("/api/sidebar-chat hard routing", () => {
  it("JSON: safety question returns deterministic safety-panel answer with mode llm", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    vi.stubEnv("MEDISYNC_LLM_BASE_URL", "http://llm.test/v1");
    const spy = llmStub();
    const res = await POST(req({ question: "Any allergies?", context: jane, mode: "llm" }));
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    const json = await res.json();
    expect(spy).not.toHaveBeenCalled();
    expect(json.source).toBe("deterministic-safety-panel");
    expect(json.answer).toContain("Penicillin");
    expect(json.identityWarning).toBeNull();
    expect(json.route).toBe("fhir-deterministic");
    expect(Array.isArray(json.citations)).toBe(true);
  });

  it("JSON default mode keeps contract fields and adds source", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    const res = await POST(req({ question: "What is the code status?", context: jane }));
    const json = await res.json();
    expect(json.source).toBe("deterministic-safety-panel");
    expect(json.answer).toMatch(/Code status/);
    expect(json.provider.kind).toBe("local-grounded");
    expect(json.route).toBeUndefined();
    expect(Array.isArray(json.conflicts)).toBe(true);
  });

  it("SSE: safety question streams meta/delta/done with source and identityWarning", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    vi.stubEnv("MEDISYNC_LLM_BASE_URL", "http://llm.test/v1");
    const spy = llmStub();
    const res = await POST(req({ question: "Any allergies?", context: janeMismatch, stream: true, mode: "llm" }));
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    const events = parseSse(await res.text());
    expect(spy).not.toHaveBeenCalled();
    expect(events.map((e) => e.event)).toEqual(["meta", "delta", "done"]);
    expect(events[0]!.data.source).toBe("deterministic-safety-panel");
    const done = events[2]!.data;
    expect(done.source).toBe("deterministic-safety-panel");
    expect(typeof done.identityWarning).toBe("string");
    expect(done.identityWarning).toMatch(/other-fax\.pdf page 1/);
    expect(String(done.answer)).toContain("Identity warning");
    expect(String(done.answer)).not.toMatch(/Sulfa/);
    expect(String(events[1]!.data.text)).toContain("Identity warning");
  });

  it("SSE via Accept header also hard-routes", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    vi.stubEnv("MEDISYNC_LLM_BASE_URL", "http://llm.test/v1");
    const spy = llmStub();
    const res = await POST(req({ question: "Is the patient DNR?", context: jane, mode: "auto" }, { accept: "text/event-stream" }));
    const events = parseSse(await res.text());
    expect(spy).not.toHaveBeenCalled();
    expect(events[2]!.data.source).toBe("deterministic-safety-panel");
  });

  it("JSON surfaces identityWarning when non-null", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    const json = await (await POST(req({ question: "Medication conflicts?", context: janeMismatch }))).json();
    expect(json.identityWarning).toMatch(/other-fax\.pdf/);
  });

  it("non-safety synthesis questions still route normally to the LLM", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    vi.stubEnv("MEDISYNC_LLM_BASE_URL", "http://llm.test/v1");
    const spy = llmStub();
    const json = await (await POST(req({ question: "Describe the cath vessel and stent details", context: jane, mode: "llm" }))).json();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(json.source).toBeUndefined();
  });

  it("non-safety streaming questions still reach the LLM path", async () => {
    const spy = vi.fn(async () => new Response("nope", { status: 503 }));
    vi.stubGlobal("fetch", spy);
    const evs: SidebarStreamEvent[] = [];
    for await (const ev of streamSidebarChat({ question: "Summarize echo findings", context: jane, conflicts, mode: "llm", env: llmEnv })) evs.push(ev);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("safety panel source parity", () => {
  it("uses the Postgres seed (notes + Encounter.reasonCode) when available, plus uploaded OCR", async () => {
    const who = { name: "Jane M. Roe", dob: "1990-02-03", mrns: ["A-100"] };
    const docs = chartDocsFromFhir({
      who,
      dob: who.dob,
      resources: [
        {
          resourceType: "DocumentReference",
          fhirId: "d1",
          resource: { date: "2026-12-10", type: { text: "Progress note" }, content: [{ attachment: { data: Buffer.from("# Code Status\nDNR / DNI per POLST\n").toString("base64") } }] },
        },
      ],
    });
    const loader = async () => ({ who, docs, chiefComplaint: { text: "Chest pain", source: "Encounter/e1" } });
    const r = await routeSafetyQuestion({ question: "Code status?", context: jane, loader });
    expect(r?.answer).toContain("DNR / DNI per POLST");
    expect(r?.safetyPanel.basis).toBe("postgres");
    expect(r?.safetyPanel.chiefComplaint).toBe("Chest pain");
    const expected = buildSafetyPanelView(docs, who, { text: "Chest pain", source: "Encounter/e1" });
    expect(r?.identityWarning).toBe(expected.identityWarning);
  });

  it("answers specialty snapshot allergy questions from the specialty safety panel", async () => {
    const r = await routeSafetyQuestion({ question: "Any allergies?", context: jane, snapshot: "chest-pain", loader: noDb });
    expect(r?.safetyPanel.basis).toBe("specialty-snapshot");
    expect(r?.source).toBe("deterministic-safety-panel");
  });

  it("hidden mismatched pages never contribute facts", async () => {
    const other = docsFromOcrPages("OCR/other-fax.pdf", "Scanned document (OCR)", "2026-12-12", mismatchedOcr.pages);
    expect(other.pages.length).toBe(1);
    const r = await routeSafetyQuestion({ question: "Code status?", context: janeMismatch, loader: noDb });
    expect(r?.answer).not.toMatch(/Full code/);
    expect(r?.identityWarning).not.toBeNull();
  });
});
