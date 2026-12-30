// Streaming + mode routing for the MediSync Clinical AI sidebar (/api/sidebar-chat).
// - mode "fhir": deterministic FHIR/OCR engine only (suggested chart answers, specialty snapshots, grounded fallback)
// - mode "llm":  always the configured LLM (OpenAI-compatible vLLM endpoint or Anthropic), even for structured questions
// - mode "auto": hybrid two-tier — deterministic fast path for structured/suggested/specialty questions, LLM otherwise
// Streaming emits provider-readable text deltas (never raw JSON) and finishes with the same structured
// response the non-streaming JSON route returns. Synthetic data only. Never logs API keys.
import Anthropic from "@anthropic-ai/sdk";
import {
  buildLlmPrompts,
  collectAllItems,
  deterministicRouteFor,
  parseLlmJson,
  resolveClinicalAiProvider,
  runClinicalSidebarChat,
  type CitedBullet,
  type ClinicalChatResponse,
  type ProviderKind,
  type QuickAction,
} from "./clinical-ai";
import type { ClinicalSourceItem, PatientClinicalContext } from "./clinical-chart";
import type { ClinicalConflict } from "./clinical-conflicts";
import { shortCiteLabel, type ProviderAnswerView } from "./clinical-suggested";
import type { SpecialtySnapshotId } from "./clinical-snapshot";
import { routeSafetyQuestion } from "./safety-panel/hard-route";

export type SidebarChatMode = "auto" | "fhir" | "llm";
export type SidebarRoute = "fhir-deterministic" | "llm-stream";

export type SidebarChatResult = ClinicalChatResponse & {
  view?: ProviderAnswerView;
  route: SidebarRoute;
  mode: SidebarChatMode;
};

export type SidebarStreamEvent =
  | {
      event: "meta";
      data: {
        route: SidebarRoute;
        mode: SidebarChatMode;
        patientId: string;
        provider: ProviderKind;
        model: string;
        /** Set to "deterministic-safety-panel" when a high-risk safety question was hard-routed (no AI). */
        source?: "deterministic-safety-panel";
      };
    }
  | { event: "delta"; data: { text: string } }
  | {
      event: "done";
      data: SidebarChatResult & {
        conflicts: ClinicalConflict[];
        ttftMs: number;
        totalMs: number;
        model: string;
        patientId: string;
      };
    }
  | { event: "error"; data: { error: string } };

export type SidebarChatParams = {
  question: string;
  context: PatientClinicalContext;
  conflicts: readonly ClinicalConflict[];
  action?: QuickAction;
  snapshot?: SpecialtySnapshotId;
  mode?: SidebarChatMode;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  /** Answer specialty snapshot questions from the live FHIR snapshot backend. */
  liveSnapshot?: boolean;
  snapshotPatient?: string;
};

/** Streaming gets a longer budget than the 12 s non-streaming call because tokens arrive progressively. */
const STREAM_TIMEOUT_MS = 45_000;
const LLM_MAX_ITEMS = 80;

const now = () => performance.now();
const round1 = (n: number) => Math.round(n * 10) / 10;

function withShortLabels(
  cites: readonly { itemId: string; label: string }[],
  byId: Map<string, ClinicalSourceItem>,
) {
  return cites.map((c) => {
    const item = byId.get(c.itemId);
    return item ? { itemId: c.itemId, label: shortCiteLabel(item) } : c;
  });
}

/** Plain provider-readable text for a structured response (used for deltas and scoring). */
export function renderResponseText(r: {
  answer: string;
  bullets?: readonly CitedBullet[];
  view?: ProviderAnswerView;
}): string {
  const lines: string[] = [];
  if (r.view) {
    const v = r.view;
    lines.push(
      [v.headline, v.flag, v.date ? `· ${v.date}` : "", v.qualifier ? `(${v.qualifier})` : ""].filter(Boolean).join(" "),
    );
    for (const l of v.lines ?? []) lines.push(l);
    for (const row of v.rows ?? []) {
      lines.push([row.badge, row.title, row.date, row.detail].filter(Boolean).join(" · "));
    }
    return lines.join("\n");
  }
  lines.push(r.answer);
  for (const b of r.bullets ?? []) lines.push(`• ${b.text}`);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// Streaming LLM prompts: provider-first plain text that streams well, with a trailing SOURCES line.
// ---------------------------------------------------------------------------------------------

function buildStreamingPrompts(
  question: string,
  ctx: PatientClinicalContext,
  conflicts: readonly ClinicalConflict[],
): { system: string; user: string } {
  const { user } = buildLlmPrompts(question, ctx, conflicts, LLM_MAX_ITEMS);
  const system = `You are MediSync Clinical AI, a clinical EHR sidebar assistant for providers.
Answer ONLY from the synthetic patient chart items, OCR document text, and detected conflicts in the user message.
Never invent clinical facts. If the requested information is not in the chart, say clearly that it is not documented
(e.g. "No MRI brain documented") and do not guess.
Write for a busy provider: first line is a short headline answer (value, finding, or "not documented"), then up to 5
short bullet lines starting with "• ". Do not repeat the patient's name. No JSON, no markdown tables.
End with a final line exactly like: SOURCES: id1, id2
listing the item "id" values that support the answer (or SOURCES: none). Cite only ids from the provided items.`;
  return { system, user };
}

type StreamedText = { content: string; ttftAt: number | null };

async function streamOpenAiCompatible(
  baseUrl: string,
  model: string,
  apiKey: string | undefined,
  prompts: { system: string; user: string },
  onDelta: (full: string) => void,
  signal?: AbortSignal,
): Promise<StreamedText> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const timeout = AbortSignal.timeout(STREAM_TIMEOUT_MS);
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: JSON.stringify({
      model,
      temperature: 0.1,
      max_tokens: 700,
      stream: true,
      messages: [
        { role: "system", content: prompts.system },
        { role: "user", content: prompts.user },
      ],
    }),
  });
  if (!res.ok || !res.body) throw new Error(`LLM endpoint returned ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let content = "";
  let ttftAt: number | null = null;
  const handleLine = (line: string) => {
    const t = line.trim();
    if (!t.startsWith("data:")) return;
    const payload = t.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    try {
      const json = JSON.parse(payload) as { choices?: { delta?: { content?: string | null } }[] };
      const piece = json.choices?.[0]?.delta?.content;
      if (piece) {
        if (ttftAt === null) ttftAt = now();
        content += piece;
        onDelta(content);
      }
    } catch {
      // ignore malformed keep-alive lines
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) !== -1) {
      handleLine(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  }
  if (buf) handleLine(buf);
  return { content, ttftAt };
}

async function streamAnthropic(
  apiKey: string,
  model: string,
  prompts: { system: string; user: string },
  onDelta: (full: string) => void,
  signal?: AbortSignal,
): Promise<StreamedText> {
  const client = new Anthropic({ apiKey, timeout: STREAM_TIMEOUT_MS });
  const stream = client.messages.stream(
    {
      model,
      max_tokens: 750,
      temperature: 0.1,
      system: prompts.system,
      messages: [{ role: "user", content: prompts.user }],
    },
    signal ? { signal } : undefined,
  );
  let content = "";
  let ttftAt: number | null = null;
  for await (const ev of stream) {
    if (ev.type === "content_block_delta" && ev.delta.type === "text_delta" && ev.delta.text) {
      if (ttftAt === null) ttftAt = now();
      content += ev.delta.text;
      onDelta(content);
    }
  }
  return { content, ttftAt };
}

/** Splits streamed model text into the visible answer and the trailing SOURCES ids (hidden while streaming). */
export function splitSourcesLine(raw: string): { visible: string; sourceIds: string[] | null } {
  const m = /\n?\s*SOURCES\s*:([^\n]*)$/i.exec(raw);
  if (m && m.index !== undefined) {
    const ids = m[1]!
      .split(/[,\s]+/)
      .map((s) => s.replace(/[\[\]`"'.]/g, "").trim())
      .filter((s) => s && !/^none$/i.test(s));
    return { visible: raw.slice(0, m.index).trimEnd(), sourceIds: ids };
  }
  // Hide a partial "SOURCES:" line that is still streaming in.
  const partial = /\n\s*S(O(U(R(C(E(S(:[^\n]*)?)?)?)?)?)?)?$/i.exec(raw);
  if (partial && partial.index !== undefined) return { visible: raw.slice(0, partial.index).trimEnd(), sourceIds: null };
  return { visible: raw.trimEnd(), sourceIds: null };
}

function parseStreamedAnswer(
  raw: string,
  allItems: readonly ClinicalSourceItem[],
): Omit<ClinicalChatResponse, "provider" | "generatedAt"> | null {
  // Backwards compatibility: if a model (e.g. a fine-tune trained on JSON) answers in JSON, parse that.
  if (/^\s*(```(json)?\s*)?\{/.test(raw)) {
    const parsed = parseLlmJson(raw, allItems);
    if (parsed) {
      const byId = new Map(allItems.map((i) => [i.id, i]));
      return {
        ...parsed,
        bullets: parsed.bullets.map((b) => ({ ...b, citations: withShortLabels(b.citations, byId) })),
        citations: withShortLabels(parsed.citations, byId),
      };
    }
  }
  const { visible, sourceIds } = splitSourcesLine(raw);
  const lines = visible
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  const byId = new Map(allItems.map((i) => [i.id, i]));
  const cited = (sourceIds ?? [])
    .map((id) => byId.get(id))
    .filter((i): i is ClinicalSourceItem => Boolean(i));
  const citations = cited.map((i) => ({ itemId: i.id, label: shortCiteLabel(i) }));
  const answer = lines[0]!.replace(/^\*\*|\*\*$/g, "");
  const bullets: CitedBullet[] = lines.slice(1).map((l) => ({
    text: l.replace(/^[•\-*]\s*/, "").replace(/\*\*/g, ""),
    citations: [],
  }));
  return { answer, bullets, citations };
}

// ---------------------------------------------------------------------------------------------
// Non-streaming mode routing (used by JSON responses and tests)
// ---------------------------------------------------------------------------------------------

export async function runSidebarChatWithMode(params: SidebarChatParams): Promise<SidebarChatResult> {
  const mode = params.mode ?? "auto";
  const r = await runClinicalSidebarChat({
    ...params,
    forceDeterministic: mode === "fhir" ? true : undefined,
    skipDeterministicRoutes: mode === "llm",
  });
  return {
    ...r,
    route: r.provider.kind === "local-grounded" ? "fhir-deterministic" : "llm-stream",
    mode,
  };
}

// ---------------------------------------------------------------------------------------------
// Streaming
// ---------------------------------------------------------------------------------------------

export async function* streamSidebarChat(
  params: SidebarChatParams,
): AsyncGenerator<SidebarStreamEvent, void, undefined> {
  const start = now();
  const mode = params.mode ?? "auto";
  const env = params.env ?? process.env;
  const patientId = params.context.patientId;
  const allItems = collectAllItems(params.context);

  // Highest-risk safety questions bypass the LLM entirely (every mode), answered from the safety panel.
  const safety = await routeSafetyQuestion(params);
  if (safety) {
    const r: SidebarChatResult = { ...safety, route: "fhir-deterministic", mode };
    const ttft = round1(now() - start);
    yield {
      event: "meta",
      data: { route: "fhir-deterministic", mode, patientId, provider: r.provider.kind, model: r.provider.model, source: safety.source },
    };
    yield { event: "delta", data: { text: renderResponseText(r) } };
    yield {
      event: "done",
      data: { ...r, conflicts: [...params.conflicts], ttftMs: ttft, totalMs: round1(now() - start), model: r.provider.model, patientId },
    };
    return;
  }

  const deterministic = async (): Promise<SidebarChatResult> => {
    const r = await runClinicalSidebarChat({ ...params, forceDeterministic: true });
    return { ...r, route: "fhir-deterministic", mode };
  };

  try {
    const provider = resolveClinicalAiProvider(env);
    const detRoute = deterministicRouteFor(params);
    const useDeterministic =
      mode === "fhir" || provider.kind === "local-grounded" || (mode === "auto" && detRoute !== null);

    if (useDeterministic) {
      const r = await deterministic();
      const ttft = round1(now() - start);
      yield {
        event: "meta",
        data: { route: "fhir-deterministic", mode, patientId, provider: r.provider.kind, model: r.provider.model },
      };
      yield { event: "delta", data: { text: renderResponseText(r) } };
      yield {
        event: "done",
        data: {
          ...r,
          conflicts: [...params.conflicts],
          ttftMs: ttft,
          totalMs: round1(now() - start),
          model: r.provider.model,
          patientId,
        },
      };
      return;
    }

    yield {
      event: "meta",
      data: { route: "llm-stream", mode, patientId, provider: provider.kind, model: provider.model },
    };

    const prompts = buildStreamingPrompts(params.question, params.context, params.conflicts);
    const queue: string[] = [];
    let emitted = "";
    const onDelta = (full: string) => {
      const visible = splitSourcesLine(full).visible;
      if (visible.length > emitted.length && visible.startsWith(emitted)) {
        queue.push(visible.slice(emitted.length));
        emitted = visible;
      }
    };

    let result: StreamedText | null = null;
    let failure: unknown = null;
    const task = (
      provider.kind === "openai-compatible" && provider.baseUrl
        ? streamOpenAiCompatible(provider.baseUrl, provider.model, env.MEDISYNC_LLM_API_KEY, prompts, onDelta, params.signal)
        : streamAnthropic(env.ANTHROPIC_API_KEY ?? "", provider.model, prompts, onDelta, params.signal)
    ).then(
      (r) => (result = r),
      (e) => (failure = e ?? new Error("stream failed")),
    );

    // Drain deltas as they arrive.
    let firstDeltaAt: number | null = null;
    while (result === null && failure === null) {
      while (queue.length) {
        if (firstDeltaAt === null) firstDeltaAt = now();
        yield { event: "delta", data: { text: queue.shift()! } };
      }
      await Promise.race([task, new Promise((r) => setTimeout(r, 15))]);
    }
    while (queue.length) {
      if (firstDeltaAt === null) firstDeltaAt = now();
      yield { event: "delta", data: { text: queue.shift()! } };
    }

    const finished = result as StreamedText | null;
    const parsed = finished ? parseStreamedAnswer(finished.content, allItems) : null;
    if (!finished || !parsed) {
      // Safe fallback: deterministic grounded answer, flagged as fallback.
      const fb = await deterministic();
      const text = renderResponseText(fb);
      yield { event: "delta", data: { text: emitted ? `\n${text}` : text } };
      const t = round1(now() - start);
      yield {
        event: "done",
        data: {
          ...fb,
          provider: { ...fb.provider, label: `${provider.label} (Local Fallback)`, fallbackUsed: true },
          conflicts: [...params.conflicts],
          ttftMs: firstDeltaAt === null ? t : round1(firstDeltaAt - start),
          totalMs: t,
          model: fb.provider.model,
          patientId,
        },
      };
      return;
    }

    const finalText = renderResponseText(parsed);
    if (finalText.startsWith(emitted) && finalText.length > emitted.length) {
      yield { event: "delta", data: { text: finalText.slice(emitted.length) } };
    }
    const ttftMs = firstDeltaAt !== null ? round1(firstDeltaAt - start) : finished.ttftAt !== null ? round1(finished.ttftAt - start) : round1(now() - start);
    yield {
      event: "done",
      data: {
        ...parsed,
        citations: parsed.citations,
        provider: { kind: provider.kind, label: provider.label, model: provider.model },
        generatedAt: new Date().toISOString(),
        route: "llm-stream",
        mode,
        conflicts: [...params.conflicts],
        ttftMs,
        totalMs: round1(now() - start),
        model: provider.model,
        patientId,
      },
    };
  } catch (e) {
    yield { event: "error", data: { error: e instanceof Error ? e.message : "stream error" } };
  }
}

export function encodeSse(ev: SidebarStreamEvent): string {
  return `event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`;
}

/** Incrementally parses an SSE byte/text stream into events (shared by UI and benchmark). */
export function createSseParser(onEvent: (event: string, data: unknown) => void) {
  let buf = "";
  const flushBlock = (block: string) => {
    let event = "message";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length === 0) return;
    try {
      onEvent(event, JSON.parse(dataLines.join("\n")));
    } catch {
      // ignore malformed event
    }
  };
  return {
    push(chunk: string) {
      buf += chunk.replace(/\r\n/g, "\n");
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) !== -1) {
        flushBlock(buf.slice(0, idx));
        buf = buf.slice(idx + 2);
      }
    },
    end() {
      if (buf.trim()) flushBlock(buf);
      buf = "";
    },
  };
}
