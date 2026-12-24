import { afterEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { POST } from "../../app/api/sidebar-chat/route";
import { buildLlmPrompts } from "./clinical-ai";
import {
  createSseParser,
  runSidebarChatWithMode,
  splitSourcesLine,
  streamSidebarChat,
  type SidebarStreamEvent,
} from "./clinical-stream";
import type { ClinicalSourceItem, PatientClinicalContext } from "./clinical-chart";
import { detectClinicalConflicts } from "./clinical-conflicts";

const item = (p: Partial<ClinicalSourceItem> & Pick<ClinicalSourceItem, "id" | "category" | "title">): ClinicalSourceItem => ({
  citationLabel: p.title,
  source: "fhir",
  provenance: { kind: "fhir", resourceType: "Observation", fhirId: p.id, snippet: "{}" },
  ...p,
});

const marcus: PatientClinicalContext = {
  patientId: "marcus",
  displayName: "Marcus Vance",
  mrn: "MV0001",
  birthDate: "1962-05-14",
  gender: "male",
  sourceSystem: "synthea",
  targetLabel: "OpenEMR 7",
  items: [
    item({ id: "t2", category: "lab", title: "Troponin I.cardiac [Mass/volume] in Serum (hs-TnI)", valueText: "42 ng/L (HIGH)", date: "2026-12-20T09:40:00" }),
    item({ id: "t1", category: "lab", title: "Troponin I.cardiac [Mass/volume] in Serum (hs-TnI)", valueText: "18 ng/L", date: "2026-12-20T07:40:00" }),
    item({ id: "e1", category: "document", title: "Transthoracic echocardiogram (TTE)", valueText: "LVEF 45% (mildly reduced). Inferior wall hypokinesis. No pericardial effusion.", date: "2026-11-12" }),
    item({ id: "c1", category: "document", title: "Left heart catheterization with coronary angiography", valueText: "85% proximal RCA stenosis, treated with DES placement.", date: "2026-10-08" }),
  ],
};

const conflicts = detectClinicalConflicts({ fhirItems: marcus.items, ocrItems: [], destinationItems: [] });
const llmEnv = { MEDISYNC_LLM_BASE_URL: "http://llm.test/v1", MEDISYNC_LLM_MODEL: "test-model" };

function sseBody(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
}

async function collect(gen: AsyncGenerator<SidebarStreamEvent>) {
  const out: SidebarStreamEvent[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

function parseSse(text: string) {
  const events: { event: string; data: unknown }[] = [];
  const p = createSseParser((event, data) => events.push({ event, data }));
  p.push(text);
  p.end();
  return events;
}

function metaOf(evs: SidebarStreamEvent[]) {
  const first = evs[0];
  expect(first?.event).toBe("meta");
  if (!first || first.event !== "meta") throw new Error("expected meta");
  return first.data;
}

function doneOf(evs: SidebarStreamEvent[]) {
  const last = evs[evs.length - 1];
  expect(last?.event).toBe("done");
  if (!last || last.event !== "done") throw new Error("expected done");
  return last.data;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("splitSourcesLine", () => {
  it("hides the trailing SOURCES line and partial prefixes while streaming", () => {
    expect(splitSourcesLine("LVEF 45%\n• Inferior wall hypokinesis\nSOURCES: e1")).toEqual({
      visible: "LVEF 45%\n• Inferior wall hypokinesis",
      sourceIds: ["e1"],
    });
    expect(splitSourcesLine("LVEF 45%\nSOUR").visible).toBe("LVEF 45%");
  });
});

describe("mode routing (non-streaming)", () => {
  it("fhir mode never calls the LLM", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const r = await runSidebarChatWithMode({ question: "Summarize the echo report findings", context: marcus, conflicts, mode: "fhir", env: llmEnv });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r.route).toBe("fhir-deterministic");
    expect(r.provider.kind).toBe("local-grounded");
  });

  it("auto mode answers suggested structured questions on the deterministic fast path", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const r = await runSidebarChatWithMode({ question: "Last troponin?", context: marcus, conflicts, mode: "auto", env: llmEnv });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r.route).toBe("fhir-deterministic");
    expect(r.view?.headline).toBe("42 ng/L");
  });

  it("llm mode sends even structured questions to the LLM", async () => {
    const fetchSpy = vi.fn(async () =>
      Response.json({ choices: [{ message: { content: JSON.stringify({ answer: "Troponin 42 ng/L", bullets: [{ text: "Up from 18", itemIds: ["t2"] }] }) } }] }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const r = await runSidebarChatWithMode({ question: "Last troponin?", context: marcus, conflicts, mode: "llm", env: llmEnv });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(r.route).toBe("llm-stream");
    expect(r.answer).toBe("Troponin 42 ng/L");
  });
});

describe("SSE streaming", () => {
  it("deterministic fast path emits meta -> delta -> done with timing", async () => {
    const evs = await collect(streamSidebarChat({ question: "Last troponin?", context: marcus, conflicts, mode: "auto", env: llmEnv }));
    expect(evs.map((e) => e.event)).toEqual(["meta", "delta", "done"]);
    const meta = metaOf(evs);
    expect(meta.route).toBe("fhir-deterministic");
    expect(meta.patientId).toBe("marcus");
    const done = doneOf(evs);
    expect(done.view?.headline).toBe("42 ng/L");
    expect(done.citations.length).toBeGreaterThan(0);
    expect(typeof done.ttftMs).toBe("number");
    expect(done.totalMs).toBeGreaterThanOrEqual(done.ttftMs);
    expect(done.model).toMatch(/deterministic/);
  });

  it("streams OpenAI-compatible tokens progressively and parses the SOURCES line into citations", async () => {
    const pieces = ["Last cath: 85% prox", "imal RCA stenosis\n• Treated with ", "DES placement.", "\nSOUR", "CES: c1, bogus-id"];
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      const body: unknown = JSON.parse(String(init?.body ?? "{}"));
      expect(isRecord(body) ? body.stream : undefined).toBe(true);
      return new Response(
        sseBody(pieces.map((p) => "data: " + JSON.stringify({ choices: [{ delta: { content: p } }] }) + "\n\n").concat(["data: [DONE]\n\n"])),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    });
    vi.stubGlobal("fetch", fetchSpy);
    const evs = await collect(streamSidebarChat({ question: "Describe the cath vessel and stent details", context: marcus, conflicts, mode: "llm", env: llmEnv }));
    expect(fetchSpy.mock.calls[0]![0]).toBe("http://llm.test/v1/chat/completions");
    expect(metaOf(evs).route).toBe("llm-stream");
    const deltas = evs.filter((e): e is Extract<SidebarStreamEvent, { event: "delta" }> => e.event === "delta").map((e) => e.data.text);
    expect(deltas.length).toBeGreaterThan(1);
    const streamed = deltas.join("");
    expect(streamed).not.toMatch(/SOURCES/);
    expect(streamed).toMatch(/85% proximal RCA stenosis/);
    const done = doneOf(evs);
    expect(done.answer).toBe("Last cath: 85% proximal RCA stenosis");
    expect(done.bullets.map((b) => b.text)).toEqual(["Treated with DES placement."]);
    expect(done.citations).toEqual([{ itemId: "c1", label: "Cath" }]);
    expect(done.model).toBe("test-model");
  });

  it("parses JSON answers from fine-tuned models that stream JSON", async () => {
    const json = JSON.stringify({ answer: "LVEF 45%", bullets: [{ text: "Inferior wall hypokinesis", itemIds: ["e1"] }] });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(sseBody(["data: " + JSON.stringify({ choices: [{ delta: { content: json } }] }) + "\n\n", "data: [DONE]\n\n"]))));
    const evs = await collect(streamSidebarChat({ question: "Summarize echo findings", context: marcus, conflicts, mode: "llm", env: llmEnv }));
    const done = doneOf(evs);
    expect(done.answer).toBe("LVEF 45%");
    expect(done.citations).toEqual([{ itemId: "e1", label: "TTE" }]);
  });

  it("falls back to the deterministic engine when the LLM stream fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 503 })));
    const evs = await collect(streamSidebarChat({ question: "Summarize echo findings", context: marcus, conflicts, mode: "llm", env: llmEnv }));
    const done = doneOf(evs);
    expect(done.provider.fallbackUsed).toBe(true);
    expect(done.route).toBe("fhir-deterministic");
  });
});

describe("/api/sidebar-chat route", () => {
  const req = (body: unknown, headers: Record<string, string> = {}) =>
    new Request("http://localhost/api/sidebar-chat", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }) as unknown as NextRequest;

  it("keeps the non-streaming JSON response backward compatible", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    const res = await POST(req({ question: "Last troponin?", context: marcus }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    const json = await res.json();
    expect(json.answer).toBeTruthy();
    expect(json.view.headline).toBe("42 ng/L");
    expect(Array.isArray(json.conflicts)).toBe(true);
    expect(json.route).toBeUndefined();
  });

  it("returns SSE events when stream: true", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    const res = await POST(req({ question: "Last troponin?", context: marcus, stream: true }));
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    const events = parseSse(await res.text());
    expect(events.map((e) => e.event)).toEqual(["meta", "delta", "done"]);
    const done = events[2]?.data;
    const meta = events[0]?.data;
    expect(isRecord(done) && isRecord(done.view) ? done.view.headline : undefined).toBe("42 ng/L");
    expect(isRecord(meta) ? meta.mode : undefined).toBe("auto");
  });

  it("returns SSE events when the client sends Accept: text/event-stream", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    const res = await POST(req({ question: "Active allergies?", context: marcus }, { accept: "text/event-stream" }));
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    expect(parseSse(await res.text()).map((e) => e.event)).toEqual(["meta", "delta", "done"]);
  });

  it("honors mode=fhir in JSON and rejects unknown modes", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    const res = await POST(req({ question: "Summarize echo findings", context: marcus, mode: "fhir" }));
    const json = await res.json();
    expect(json.route).toBe("fhir-deterministic");
    const bad = await POST(req({ question: "x", context: marcus, mode: "magic" }));
    expect(bad.status).toBe(400);
  });
});

describe("buildLlmPrompts provenance documents", () => {
  it("includes numbered FHIR1 documents while keeping items, conflicts, and ocrExcerpt intact", () => {
    const { system, user } = buildLlmPrompts("Last troponin?", marcus, conflicts);
    expect(system).toContain("[doc_id:SECTION]");
    const payload = JSON.parse(user);
    expect(Array.isArray(payload.items)).toBe(true);
    expect(Array.isArray(payload.conflicts)).toBe(true);
    expect("ocrExcerpt" in payload).toBe(true);
    expect(Array.isArray(payload.documents)).toBe(true);
    expect(payload.documents[0].doc_id).toBe("FHIR1");
    expect(payload.documents[0].lines[0]).toMatch(/^p1\.l1\| /);
    expect(payload.documents[0].lines.join("\n")).toContain("LABS");
    expect(payload.documents[0].lines.join("\n")).toContain("Troponin");
  });
});
