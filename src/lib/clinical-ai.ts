// Pluggable clinical AI sidebar backend supporting:
// 1) OpenAI-compatible endpoint via MEDISYNC_LLM_BASE_URL (for fine-tuned MedGemma / Llama / Qwen / Mistral)
// 2) Anthropic Claude via ANTHROPIC_API_KEY (configurable with MEDISYNC_ANTHROPIC_MODEL)
// 3) Deterministic grounded clinical engine fallback (always accurate, always cited)
import Anthropic from "@anthropic-ai/sdk";
import type { ClinicalSourceItem, PatientClinicalContext } from "./clinical-chart";
import type { ClinicalConflict } from "./clinical-conflicts";
import { answerSuggestedChartQuestion, detectSuggestedQuestion } from "./clinical-suggested";
import {
  answerSpecialtySnapshotQuestion,
  type SpecialtySnapshotId,
} from "./clinical-snapshot";
import { abstentionAnswer, conceptTerms, relevantItems } from "./clinical-abstention";
import { buildClinicalHandoffSummary, isClinicalHandoffSummary } from "./clinical-handoff";
import { routeSafetyQuestion } from "./safety-panel/hard-route";

export type ProviderKind = "openai-compatible" | "anthropic" | "local-grounded";

export type ProviderConfig = {
  kind: ProviderKind;
  label: string;
  model: string;
  baseUrl?: string;
};

export type CitedBullet = {
  text: string;
  citations: { itemId: string; label: string }[];
};

export type ClinicalChatResponse = {
  answer: string;
  bullets: CitedBullet[];
  citations: { itemId: string; label: string }[];
  /** Provider-first structured layout (suggested chart answers). */
  view?: import("./clinical-suggested").ProviderAnswerView;
  provider: {
    kind: ProviderKind;
    label: string;
    model: string;
    fallbackUsed?: boolean;
  };
  generatedAt: string;
};

export type QuickAction =
  | "problems"
  | "meds"
  | "allergies"
  | "labs"
  | "scanned_docs"
  | "conflicts"
  | "transfer_note"
  | "chest_pain_workup"
  | "elderly_fall_workup"
  | "obgyn_summary"
  | "pediatric_summary"
  | "free_text";

const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-20250514";
const DEFAULT_OPENAI_COMPAT_MODEL = "medgemma-27b-it";

/**
 * Resolves the active LLM provider purely from environment configuration without exposing secrets.
 */
export function resolveClinicalAiProvider(
  env: Record<string, string | undefined> = process.env,
): ProviderConfig {
  const baseUrl = env.MEDISYNC_LLM_BASE_URL?.trim();
  if (baseUrl) {
    const model = env.MEDISYNC_LLM_MODEL?.trim() || DEFAULT_OPENAI_COMPAT_MODEL;
    return {
      kind: "openai-compatible",
      label: "Custom LLM · Grounded",
      model,
      baseUrl: baseUrl.replace(/\/+$/, ""),
    };
  }
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim();
  if (anthropicKey) {
    const model = env.MEDISYNC_ANTHROPIC_MODEL?.trim() || DEFAULT_ANTHROPIC_MODEL;
    return {
      kind: "anthropic",
      label: "Claude · Grounded",
      model,
    };
  }
  return {
    kind: "local-grounded",
    label: "Local Grounded Engine",
    model: "deterministic-fhir-ocr-v1",
  };
}

export function collectAllItems(ctx: PatientClinicalContext): ClinicalSourceItem[] {
  return [
    ...(ctx.items ?? []),
    ...(ctx.ocrDocument?.extractedItems ?? []),
    ...(ctx.destinationItems ?? []),
  ];
}

function dedupeCitations(
  cites: readonly { itemId: string; label: string }[],
): { itemId: string; label: string }[] {
  const seen = new Set<string>();
  const out: { itemId: string; label: string }[] = [];
  for (const c of cites) {
    if (seen.has(c.itemId)) continue;
    seen.add(c.itemId);
    out.push(c);
  }
  return out;
}

function inferAction(question: string, explicit?: QuickAction): QuickAction {
  if (explicit && explicit !== "free_text") return explicit;
  const q = question.toLowerCase();
  if (/(conflict|duplicate|mismatch|interact|flag|alert|warning|safe)/.test(q)) return "conflicts";
  if (/(soap|transfer note|handoff|discharge note|draft note)/.test(q)) return "transfer_note";
  if (/(scan|pdf|fax|ocr|discharge summary|what changed)/.test(q)) return "scanned_docs";
  if (/(allerg|penicillin|reaction|beta-lactam)/.test(q)) return "allergies";
  if (/(med|drug|dose|lisinopril|amoxicillin|statin|rx|prescri)/.test(q)) return "meds";
  if (/(lab|vital|creatinine|potassium|a1c|bp|blood pressure|observation)/.test(q)) return "labs";
  if (/(problem|diagnos|condition|hypertension|pmh)/.test(q)) return "problems";
  return "free_text";
}

/**
 * Deterministic, 100% chart- and OCR-grounded clinical Q&A engine.
 * Used when no API key is configured, in offline tests, or as automatic fallback if an upstream LLM fails.
 */
export function runDeterministicClinicalChat(
  question: string,
  ctx: PatientClinicalContext,
  conflicts: readonly ClinicalConflict[],
  explicitAction?: QuickAction,
): Omit<ClinicalChatResponse, "provider" | "generatedAt"> {
  const allItems = collectAllItems(ctx);
  const byId = new Map(allItems.map((i) => [i.id, i]));
  const action = inferAction(question, explicitAction);
  const bullets: CitedBullet[] = [];

  if (action === "conflicts") {
    if (conflicts.length === 0) {
      return {
        answer: `No clinical conflicts or duplicates were detected for ${ctx.displayName} across the current FHIR bundle and documents.`,
        bullets: [],
        citations: [],
      };
    }
    for (const c of conflicts) {
      bullets.push({
        text: `[${c.severity.toUpperCase()}] ${c.title} — ${c.detail} Recommendation: ${c.recommendation}`,
        citations: c.citations.map((x) => ({ itemId: x.id, label: x.label })),
      });
    }
    const allCites = dedupeCitations(bullets.flatMap((b) => b.citations));
    return {
      answer: `Flagged ${conflicts.length} clinical reconciliation ${conflicts.length === 1 ? "item" : "items"} for ${ctx.displayName} prior to transfer:`,
      bullets,
      citations: allCites,
    };
  }

  if (action === "scanned_docs") {
    const ocr = ctx.ocrDocument;
    if (!ocr) {
      return {
        answer:
          "No scanned PDF or fax is loaded yet. Upload a scanned PDF/image or click 'Load Sample Scanned Discharge Summary' to run OCR extraction and compare it against the FHIR chart.",
        bullets: [],
        citations: [],
      };
    }
    for (const item of ocr.extractedItems.slice(0, 8)) {
      bullets.push({
        text: `${item.category.toUpperCase()}: ${item.title}${item.valueText ? ` (${item.valueText})` : ""}`,
        citations: [{ itemId: item.id, label: item.citationLabel }],
      });
    }
    const critical = conflicts.filter((c) => c.severity !== "info");
    if (critical.length > 0) {
      for (const c of critical.slice(0, 2)) {
        bullets.push({
          text: `Reconciliation Alert: ${c.title}`,
          citations: c.citations.map((x) => ({ itemId: x.id, label: x.label })),
        });
      }
    }
    return {
      answer: `Extracted ${ocr.extractedItems.length} clinical items from ${ocr.filename} (${ocr.pages.length} ${ocr.pages.length === 1 ? "page" : "pages"}, method: ${ocr.method}):`,
      bullets,
      citations: dedupeCitations(bullets.flatMap((b) => b.citations)),
    };
  }

  if (action === "transfer_note" && isClinicalHandoffSummary(question, explicitAction)) {
    return buildClinicalHandoffSummary(ctx);
  }

  if (action === "transfer_note") {
    const note = draftTransferSoapNote(ctx, conflicts, "transfer");
    const topItems = allItems.slice(0, 5);
    const cites = topItems.map((i) => ({ itemId: i.id, label: i.citationLabel }));
    return {
      answer: `Drafted a clinician-editable Transfer Summary for ${ctx.displayName} grounded in ${allItems.length} chart & OCR items (open the Note tab to edit or attach as a FHIR DocumentReference):`,
      bullets: note
        .split("\n")
        .filter((l) => l.startsWith("- ") || /^(SUBJECTIVE|OBJECTIVE|ASSESSMENT|PLAN|RECONCILIATION)/i.test(l))
        .slice(0, 6)
        .map((line, idx) => ({
          text: line.replace(/^-\s+/, ""),
          citations: cites[idx] ? [cites[idx]!] : cites.slice(0, 1),
        })),
      citations: cites,
    };
  }

  const categoryMap: Partial<Record<QuickAction, ClinicalSourceItem["category"]>> = {
    problems: "problem",
    meds: "medication",
    allergies: "allergy",
    labs: "lab",
  };
  const cat = categoryMap[action];
  if (cat) {
    let matched = allItems.filter((i) => i.category === cat);
    // A question naming a specific test/drug/condition (e.g. "most recent hemoglobin A1c?") must match
    // that concept; otherwise abstain instead of listing every item in the category.
    const specific = specificConceptTerms(question, action);
    if (specific.length > 0) {
      const relevant = relevantItems(question, allItems).filter(
        (m) => m.item.category === cat || specific.some((t) => m.matched.includes(t)),
      );
      const inConcept = relevant.filter((m) => specific.every((t) => m.matched.includes(t)) || m.score >= specific.length);
      const hits = (inConcept.length ? inConcept : relevant).map((m) => m.item);
      if (hits.length === 0) return abstentionAnswer(question, allItems);
      matched = hits;
    }
    if (matched.length === 0) {
      return {
        answer: `No ${action} entries are documented in ${ctx.displayName}'s current FHIR bundle or scanned documents.`,
        bullets: [],
        citations: [],
      };
    }
    for (const item of matched.slice(0, 8)) {
      const srcTag =
        item.source === "ocr"
          ? "Scanned PDF"
          : item.source === "destination"
            ? "Destination EHR"
            : "FHIR";
      bullets.push({
        text: `${item.title}${item.valueText ? `: ${item.valueText}` : ""}${item.status ? ` (${item.status})` : ""} — ${srcTag}`,
        citations: [{ itemId: item.id, label: item.citationLabel }],
      });
    }
    if (cat === "medication" || cat === "allergy") {
      const relevantConflicts = conflicts.filter(
        (c) => c.kind === "allergy_medication" || c.kind === "dose_mismatch",
      );
      for (const c of relevantConflicts.slice(0, 2)) {
        bullets.push({
          text: `Safety Flag: ${c.title}`,
          citations: c.citations.map((x) => ({ itemId: x.id, label: x.label })),
        });
      }
    }
    return {
      answer: `Found ${matched.length} ${action} ${matched.length === 1 ? "entry" : "entries"} for ${ctx.displayName}:`,
      bullets,
      citations: dedupeCitations(bullets.flatMap((b) => b.citations)),
    };
  }

  // Free-text grounded search across all chart & OCR items.
  // Only records that genuinely match a content term (or clinical synonym) of the question are
  // returned; substring hits on filler words ("did" inside "clopidogrel") no longer count.
  const terms = conceptTerms(question);
  const scored = relevantItems(question, allItems).slice(0, 6);

  if (scored.length > 0) {
    for (const { item } of scored) {
      bullets.push({
        text: `${item.title}${item.valueText ? `: ${item.valueText}` : ""} (${item.source === "ocr" ? "Scanned PDF" : item.source === "destination" ? "Destination EHR" : "FHIR"})`,
        citations: [{ itemId: item.id, label: item.citationLabel }],
      });
    }
    return {
      answer: `Matched ${scored.length} grounded chart ${scored.length === 1 ? "record" : "records"} for your question on ${ctx.displayName}:`,
      bullets,
      citations: dedupeCitations(bullets.flatMap((b) => b.citations)),
    };
  }

  // The question asked about a specific concept that is not in the chart: abstain honestly.
  if (terms.length > 0) return abstentionAnswer(question, allItems);

  // Default concise clinical overview (generic questions only, e.g. "summarize this chart")
  const probs = allItems.filter((i) => i.category === "problem").slice(0, 2);
  const meds = allItems.filter((i) => i.category === "medication").slice(0, 3);
  const allergies = allItems.filter((i) => i.category === "allergy").slice(0, 2);
  for (const item of [...probs, ...meds, ...allergies]) {
    bullets.push({
      text: `${item.category.toUpperCase()}: ${item.title}`,
      citations: [{ itemId: item.id, label: item.citationLabel }],
    });
  }
  if (conflicts.length > 0 && conflicts[0]) {
    const top = conflicts[0];
    bullets.push({
      text: `Top Alert: ${top.title}`,
      citations: top.citations
        .filter((c) => byId.has(c.id))
        .map((c) => ({ itemId: c.id, label: c.label })),
    });
  }

  return {
    answer: `Clinical snapshot for ${ctx.displayName} (MRN ${ctx.mrn}) across ${ctx.items.length} FHIR resources${ctx.ocrDocument ? ` and ${ctx.ocrDocument.extractedItems.length} OCR items` : ""}:`,
    bullets,
    citations: dedupeCitations(bullets.flatMap((b) => b.citations)),
  };
}

const CATEGORY_WORDS: Partial<Record<QuickAction, RegExp>> = {
  problems: /^(problems?|diagnos[ie]s|diagnosis|conditions?|pmh|medical|active)$/,
  meds: /^(meds?|medications?|drugs?|dose|doses|rx|prescriptions?|prescribed|active|home)$/,
  allergies: /^(allerg(y|ies)|allergic|reactions?|active)$/,
  labs: /^(labs?|vitals?|observations?|blood|work)$/,
};

/** Concept terms beyond the category word itself, e.g. ["creatinine"] in "What is the creatinine?". */
function specificConceptTerms(question: string, action: QuickAction): string[] {
  const re = CATEGORY_WORDS[action];
  return conceptTerms(question).filter((t) => !(re && re.test(t)));
}

/**
 * Generates a clinician-editable Transfer / SOAP Note grounded in the FHIR chart, OCR doc, and conflict alerts.
 */
export function draftTransferSoapNote(
  ctx: PatientClinicalContext,
  conflicts: readonly ClinicalConflict[],
  format: "soap" | "transfer" = "transfer",
): string {
  const allItems = collectAllItems(ctx);
  const probs = allItems.filter((i) => i.category === "problem");
  const meds = allItems.filter((i) => i.category === "medication");
  const allergies = allItems.filter((i) => i.category === "allergy");
  const labs = allItems.filter((i) => i.category === "lab");

  const header =
    format === "soap"
      ? `CLINICAL SOAP HANDOFF NOTE — ${ctx.displayName} (MRN: ${ctx.mrn})`
      : `EHR TRANSFER SUMMARY NOTE — ${ctx.displayName} (MRN: ${ctx.mrn})`;

  const lines: string[] = [
    header,
    `Date: ${new Date().toISOString().slice(0, 10)} | Source: ${ctx.sourceSystem} -> Target: ${ctx.targetLabel}`,
    `DOB: ${ctx.birthDate ?? "Unknown"} | Sex: ${ctx.gender ?? "Unknown"}`,
    "",
    "SUBJECTIVE / REASON FOR TRANSFER",
    `- Cross-EHR chart transfer and medication reconciliation${ctx.ocrDocument ? ` incorporating scanned document "${ctx.ocrDocument.filename}"` : ""}.`,
    "",
    "OBJECTIVE / KEY CLINICAL DATA",
    `- Active Problems (${probs.length}): ${probs.slice(0, 5).map((p) => p.title).join("; ") || "None documented"}`,
    `- Medications (${meds.length}): ${meds.slice(0, 6).map((m) => m.title).join("; ") || "None documented"}`,
    `- Allergies (${allergies.length}): ${allergies.map((a) => a.title).join("; ") || "NKDA / None documented"}`,
    `- Recent Labs/Vitals (${labs.length}): ${labs.slice(0, 5).map((l) => `${l.title}${l.valueText ? ` ${l.valueText}` : ""}`).join("; ") || "None documented"}`,
    "",
    "ASSESSMENT & RECONCILIATION ALERTS",
  ];

  if (conflicts.length === 0) {
    lines.push("- No allergy, dose-mismatch, or duplicate conflicts identified during automated review.");
  } else {
    for (const c of conflicts) {
      lines.push(`- [${c.severity.toUpperCase()}] ${c.title}: ${c.recommendation}`);
    }
  }

  lines.push(
    "",
    "PLAN",
    "- Clinician to review highlighted provenance citations and resolve any flagged conflicts prior to signing.",
    `- Attach this reconciled summary as a FHIR DocumentReference for ${ctx.targetLabel}.`,
  );

  return lines.join("\n");
}

export type NumberedProvenanceDocument = {
  doc_id: string;
  type: string;
  title: string;
  lines: string[];
};

/**
 * Builds numbered provenance documents matching the fine-tuned MediSync LLM contract
 * ([doc_id:SECTION] and [doc_id:pPAGE.lLINE] citations resolved against numbered lines).
 */
export function buildNumberedDocuments(
  ctx: PatientClinicalContext,
  items: readonly ClinicalSourceItem[],
): NumberedProvenanceDocument[] {
  const docs: NumberedProvenanceDocument[] = [];
  const fhirLines: string[] = [
    `Patient: ${ctx.displayName}   MRN: ${ctx.mrn}   DOB: ${ctx.birthDate ?? "Unknown"}   Sex: ${ctx.gender ?? "Unknown"}`,
    `Route: ${ctx.sourceSystem} -> ${ctx.targetLabel}`,
  ];
  const sections: [string, ClinicalSourceItem["category"]][] = [
    ["PROBLEMS", "problem"],
    ["MEDICATIONS", "medication"],
    ["ALLERGIES", "allergy"],
    ["LABS", "lab"],
    ["REPORTS_AND_PROCEDURES", "document"],
  ];
  for (const [header, cat] of sections) {
    const group = items.filter((i) => i.category === cat && i.source !== "ocr");
    if (group.length === 0) continue;
    fhirLines.push("", header);
    for (const i of group) {
      const parts = [i.title];
      if (i.valueText) parts.push(i.valueText);
      if (i.status) parts.push(`status=${i.status}`);
      if (i.date) parts.push(`date=${i.date}`);
      fhirLines.push(`- ${parts.join(" | ")} (id=${i.id})`);
    }
  }
  docs.push({
    doc_id: "FHIR1",
    type: "fhir_chart",
    title: "FHIR Clinical Chart Summary",
    lines: fhirLines.map((line, idx) => `p1.l${idx + 1}| ${line}`),
  });

  if (ctx.ocrDocument) {
    const ocrLines: string[] = [];
    for (const page of ctx.ocrDocument.pages) {
      const pageLines = page.lines.length > 0 ? page.lines : page.text.split("\n");
      for (let i = 0; i < pageLines.length && ocrLines.length < 120; i++) {
        ocrLines.push(`p${page.page}.l${i + 1}| ${pageLines[i]}`);
      }
    }
    docs.push({
      doc_id: "OCR1",
      type: "scanned_document",
      title: ctx.ocrDocument.filename,
      lines: ocrLines,
    });
  }

  return docs;
}

export function buildLlmPrompts(
  question: string,
  ctx: PatientClinicalContext,
  conflicts: readonly ClinicalConflict[],
  maxItems = 32,
): { system: string; user: string } {
  const allItems = collectAllItems(ctx);
  // Select clinically balanced, deduplicated items across all categories so allergies/reports
  // are never crowded out by dozens of repeated vitals or historical refills, while staying compact.
  const seenKey = new Set<string>();
  const deduped = allItems.filter((i) => {
    const key = `${i.category}|${i.source}|${i.title}|${i.valueText ?? ""}|${i.status ?? ""}`;
    if (seenKey.has(key)) return false;
    seenKey.add(key);
    return true;
  });
  const cap = Math.min(maxItems, 48);
  const quotas: [ClinicalSourceItem["category"], number][] = [
    ["allergy", 10],
    ["problem", 10],
    ["medication", 12],
    ["lab", 10],
    ["document", 10],
  ];
  const picked: ClinicalSourceItem[] = [];
  const pickedIds = new Set<string>();
  for (const [cat, limit] of quotas) {
    for (const item of deduped.filter((i) => i.category === cat).slice(0, limit)) {
      if (picked.length < cap && !pickedIds.has(item.id)) {
        picked.push(item);
        pickedIds.add(item.id);
      }
    }
  }
  for (const item of deduped) {
    if (picked.length >= cap) break;
    if (!pickedIds.has(item.id)) {
      picked.push(item);
      pickedIds.add(item.id);
    }
  }
  const selectedItems = picked;
  const compactItems = selectedItems.map((i) => ({
    id: i.id,
    label: i.citationLabel,
    category: i.category,
    source: i.source,
    title: i.title,
    value: i.valueText,
    status: i.status,
    ...(maxItems > 32 && i.date ? { date: i.date } : {}),
  }));
  const compactConflicts = conflicts.map((c) => ({
    severity: c.severity,
    kind: c.kind,
    title: c.title,
    detail: c.detail,
    sourceItemIds: c.sourceItemIds,
  }));
  const documents = buildNumberedDocuments(ctx, selectedItems);

  const system = `You are MediSync Clinical AI, an Evidently-style clinical EHR sidebar assistant.
Answer ONLY using the provided synthetic patient FHIR resources, OCR document items, and detected conflicts.
Never invent clinical facts. Cite exact item IDs from the provided list for every bullet.
Every bullet must also end with inline source provenance citations in the form [doc_id:SECTION] (SECTION = the document's section header, e.g. [FHIR1:MEDICATIONS] or [OCR1:ACTIVE_MEDICATIONS]); [doc_id:pPAGE.lLINE] line citations are also accepted. Both are resolved against the numbered lines in "documents".
If the answer is not in the provided documents, say "Not documented in transfer packet" and do not guess.
You are a documentation aid, not medical advice and not clinical decision support.
Respond strictly as JSON with this shape:
{"answer": "1-2 sentence clinical summary", "bullets": [{"text": "concise factual clinical bullet [doc_id:SECTION]", "itemIds": ["fhir-med-1", "ocr-med-1"]}]}`;

  const user = JSON.stringify({
    patient: {
      name: ctx.displayName,
      mrn: ctx.mrn,
      dob: ctx.birthDate,
      gender: ctx.gender,
      route: `${ctx.sourceSystem} -> ${ctx.targetLabel}`,
    },
    question,
    items: compactItems,
    conflicts: compactConflicts,
    ocrExcerpt: ctx.ocrDocument ? ctx.ocrDocument.fullText.slice(0, 1800) : null,
    documents,
  });

  return { system, user };
}

export function parseLlmJson(
  raw: string,
  allItems: readonly ClinicalSourceItem[],
): Omit<ClinicalChatResponse, "provider" | "generatedAt"> | null {
  try {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start === -1 || end <= start) return null;
    const parsed = JSON.parse(raw.slice(start, end + 1)) as {
      answer?: unknown;
      bullets?: unknown;
    };
    if (typeof parsed.answer !== "string" || !parsed.answer.trim()) return null;
    const byId = new Map(allItems.map((i) => [i.id, i]));
    const bullets: CitedBullet[] = [];
    if (Array.isArray(parsed.bullets)) {
      for (const b of parsed.bullets.slice(0, 8)) {
        if (!b || typeof b !== "object") continue;
        const text = typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text.trim() : "";
        if (!text) continue;
        const ids = Array.isArray((b as { itemIds?: unknown }).itemIds)
          ? ((b as { itemIds: unknown[] }).itemIds.filter((x): x is string => typeof x === "string"))
          : [];
        const citations = ids
          .map((id) => byId.get(id))
          .filter((item): item is ClinicalSourceItem => Boolean(item))
          .map((item) => ({ itemId: item.id, label: item.citationLabel }));
        bullets.push({ text, citations });
      }
    }
    return {
      answer: parsed.answer.trim(),
      bullets,
      citations: dedupeCitations(bullets.flatMap((b) => b.citations)),
    };
  } catch {
    return null;
  }
}

/**
 * Which deterministic fast path (if any) answers this request in hybrid "auto" mode:
 * suggested chart questions and specialty snapshot questions never wait on an LLM.
 */
export function deterministicRouteFor(params: {
  question: string;
  action?: QuickAction;
  snapshot?: SpecialtySnapshotId;
}): "suggested" | "specialty" | null {
  const specialtyAction =
    params.action === "chest_pain_workup" ||
    params.action === "elderly_fall_workup" ||
    params.action === "obgyn_summary" ||
    params.action === "pediatric_summary";
  if (params.snapshot || specialtyAction) return "specialty";
  return detectSuggestedQuestion(params.question) ? "suggested" : null;
}

/**
 * Main entry point for /api/sidebar-chat. Routes to OpenAI-compatible LLM, Anthropic Claude,
 * or the deterministic grounded clinical engine, with automatic safe fallback.
 */
export async function runClinicalSidebarChat(params: {
  question: string;
  context: PatientClinicalContext;
  conflicts: readonly ClinicalConflict[];
  action?: QuickAction;
  /** When set, answer from the active specialty cross-EHR snapshot with verifiable citations. */
  snapshot?: SpecialtySnapshotId;
  env?: Record<string, string | undefined>;
  forceDeterministic?: boolean;
  /** LLM-only benchmark mode: bypass the suggested-question and specialty deterministic fast paths. */
  skipDeterministicRoutes?: boolean;
  /** Answer specialty snapshot questions from the live FHIR snapshot backend. */
  liveSnapshot?: boolean;
  snapshotPatient?: string;
}): Promise<ClinicalChatResponse> {
  // Highest-risk safety questions (code status, allergies, medication conflicts) are answered from the
  // deterministic safety panel with no AI, before any LLM call, in every mode.
  const safety = await routeSafetyQuestion(params);
  if (safety) return safety;
  const env = params.env ?? process.env;
  const provider = params.forceDeterministic
    ? {
        kind: "local-grounded" as const,
        label: "Local Grounded Engine",
        model: "deterministic-fhir-ocr-v1",
      }
    : resolveClinicalAiProvider(env);

  const allItems = collectAllItems(params.context);
  const generatedAt = new Date().toISOString();

  // Suggested chart questions (last echo, troponin, blood thinners, ...) are answered deterministically
  // from this patient's own chart so every suggested chip gets a grounded, cited answer.
  const suggested = params.snapshot || params.skipDeterministicRoutes ? null : detectSuggestedQuestion(params.question);
  if (suggested && !params.action?.endsWith("_workup") && params.action !== "obgyn_summary" && params.action !== "pediatric_summary") {
    const snap = answerSuggestedChartQuestion(suggested, params.context);
    return {
      ...snap,
      provider: {
        kind: "local-grounded",
        label: "Chart · Grounded",
        model: "deterministic-fhir-ocr-chart-v1",
      },
      generatedAt,
    };
  }

  const activeSpecialty: SpecialtySnapshotId | undefined = params.skipDeterministicRoutes
    ? undefined
    : params.snapshot ??
    (params.action === "chest_pain_workup"
      ? "chest-pain"
      : params.action === "elderly_fall_workup"
        ? "elderly-fall"
        : params.action === "obgyn_summary"
          ? "obgyn"
          : params.action === "pediatric_summary"
            ? "pediatrics"
            : undefined);

  if (activeSpecialty) {
    // Grounded deterministically in the cross-EHR snapshot so every citation resolves to a
    // verifiable FHIR R4 resource or OCR line, independent of the configured LLM.
    const snap = answerSpecialtySnapshotQuestion(activeSpecialty, params.question);
    return {
      ...snap,
      provider: {
        kind: "local-grounded",
        label: "Cross-EHR Snapshot · Grounded",
        model: "deterministic-fhir-ocr-snapshot-v1",
      },
      generatedAt,
    };
  }

  if (provider.kind === "openai-compatible" && provider.baseUrl) {
    try {
      const { system, user } = buildLlmPrompts(params.question, params.context, params.conflicts);
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (env.MEDISYNC_LLM_API_KEY) {
        headers.Authorization = `Bearer ${env.MEDISYNC_LLM_API_KEY}`;
      }
      const res = await fetch(`${provider.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({
          model: provider.model,
          temperature: 0.1,
          max_tokens: 700,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          choices?: { message?: { content?: string } }[];
        };
        const content = json.choices?.[0]?.message?.content ?? "";
        const parsed = parseLlmJson(content, allItems);
        if (parsed) {
          return {
            ...parsed,
            provider: { kind: provider.kind, label: provider.label, model: provider.model },
            generatedAt,
          };
        }
      }
    } catch {
      // Fall through cleanly to deterministic grounded engine
    }
  } else if (provider.kind === "anthropic" && env.ANTHROPIC_API_KEY) {
    try {
      const { system, user } = buildLlmPrompts(params.question, params.context, params.conflicts);
      const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 12_000 });
      const msg = await client.messages.create({
        model: provider.model,
        max_tokens: 750,
        temperature: 0.1,
        system,
        messages: [{ role: "user", content: user }],
      });
      const content = msg.content
        .flatMap((b) => (b.type === "text" ? [b.text] : []))
        .join("");
      const parsed = parseLlmJson(content, allItems);
      if (parsed) {
        return {
          ...parsed,
          provider: { kind: provider.kind, label: provider.label, model: provider.model },
          generatedAt,
        };
      }
    } catch {
      // Fall through cleanly to deterministic grounded engine
    }
  }

  const fallback = runDeterministicClinicalChat(
    params.question,
    params.context,
    params.conflicts,
    params.action,
  );
  return {
    ...fallback,
    provider: {
      kind: "local-grounded",
      label:
        provider.kind === "local-grounded"
          ? "Local Grounded Engine"
          : `${provider.label} (Local Fallback)`,
      model: "deterministic-fhir-ocr-v1",
      fallbackUsed: provider.kind !== "local-grounded",
    },
    generatedAt,
  };
}
