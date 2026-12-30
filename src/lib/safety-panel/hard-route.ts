// Deterministic safety-query router for the sidebar chat.
// Questions about the three highest-risk safety domains (code status, allergies, medication conflicts)
// are answered straight from the deterministic safety panel, with no AI, before any LLM call, in every
// mode ("auto", "fhir", "llm") and on both the JSON and SSE paths. Synthetic data only.
import type { ClinicalSourceItem, PatientClinicalContext } from "@/lib/clinical-chart";
import type { CitedBullet } from "@/lib/clinical-ai";
import type { ProviderAnswerView, ProviderCitation, ProviderRow } from "@/lib/clinical-suggested";
import {
  buildSafetyPanelView,
  docFromLines,
  docsFromOcrPages,
  identityHeader,
  type PanelFact,
  type SafetyPanelView,
} from "./fhir-adapter";
import type { ChartDoc, PatientIdentity } from "./chart-search";
import { specialtySafetyPanel } from "./specialty";
import { buildAllSpecialtySnapshots, type SnapshotEvidence, type SnapshotPatient } from "@/lib/clinical-snapshot";

export type SafetyDomain = "code_status" | "allergies" | "medication_conflicts";
export const DETERMINISTIC_SAFETY_SOURCE = "deterministic-safety-panel" as const;

// ---------------------------------------------------------------- detection

const CODE_STATUS =
  /\b(?:dnr|dnar|dni|full code|code status|resuscitat\w*|polst|molst|comfort care|comfort measures|hospice|cmo|dnh|advance directives?|do not (?:attempt )?resuscitate|do not intubate|allow natural death)\b/i;
const ALLERGY =
  /\ballerg\w*|\banaphyla\w*|\bnkda\b|\bnka\b|\b(?:drug|medication|med) (?:reactions?|intoleran\w*)\b|\badverse (?:drug )?reactions?\b|\bintoleran\w* to\b/i;
const MED_CONFLICT =
  /\b(?:medication|medicine|med|drug)s?[- ](?:conflicts?|interactions?|discrepanc\w*|reconcil\w*)\b|\bdrug[- ]drug\b|\binteractions?\b|\bduplicate (?:therapy|therapies|medications?|meds|drugs?|anticoagul\w*|prescriptions?)\b|\b(?:reconcil\w*) (?:conflicts?|discrepanc\w*|issues?)\b|\b(?:anticoagul\w*|antiplatelet|nsaid|qt)[- ]?(?:related )?(?:conflicts?|interactions?|combinations?)\b|\b(?:on[- ]hold|held|stopped|discontinued|dc'?d) (?:medications?|meds|drugs?|orders?)\b|\b(?:medications?|meds|drugs?) (?:that (?:are|were) |which are |are |were )?(?:on[- ]hold|held|stopped|discontinued)\b|\bmed(?:ication)? rec(?:onciliation)?\b/i;

/** Which safety domains (if any) a sidebar question asks about. Empty = not a safety question. */
export function detectSafetyDomains(question: string, action?: string): SafetyDomain[] {
  const q = question ?? "";
  const out: SafetyDomain[] = [];
  if (CODE_STATUS.test(q)) out.push("code_status");
  if (ALLERGY.test(q) || action === "allergies") out.push("allergies");
  if (MED_CONFLICT.test(q)) out.push("medication_conflicts");
  return out;
}

// ---------------------------------------------------------------- panel sources

export type SafetyPanelLoader = (patientId: string) => Promise<{
  who: PatientIdentity;
  docs: ChartDoc[];
  chiefComplaint: { text: string; source: string | null } | null;
} | null>;

/**
 * Postgres seed loader (same records, Encounter.reasonCode and notes the pinned panel uses).
 * Registered by the server route (hard-route-server.ts) so client bundles never pull in the database driver.
 * Without it, the panel is built from the request's own context.
 */
let registeredLoader: SafetyPanelLoader | null = null;
export function registerSafetyPanelLoader(loader: SafetyPanelLoader | null): void {
  registeredLoader = loader;
}
const noLoader: SafetyPanelLoader = async () => null;
let registeredLive: LiveSpecialtyLookup | null = null;
export function registerLiveSpecialtyLookup(lookup: LiveSpecialtyLookup | null): void {
  registeredLive = lookup;
}

const STOPPED = new Set(["stopped", "cancelled", "completed"]);

/** Fallback chart built from the request's own context items (structured FHIR items + OCR pages). */
export function docsFromContext(ctx: PatientClinicalContext): { who: PatientIdentity; docs: ChartDoc[] } {
  const who: PatientIdentity = { name: ctx.displayName, dob: ctx.birthDate ?? "", mrns: ctx.mrn ? [ctx.mrn] : [] };
  const header = [identityHeader({ name: who.name, dob: ctx.birthDate, mrn: ctx.mrn || null })];
  const docs: ChartDoc[] = [];
  const active: { line: string; date: string }[] = [];
  const stopped: { line: string; date: string }[] = [];
  for (const it of ctx.items ?? []) {
    if (it.source !== "fhir") continue;
    const p = it.provenance;
    const id = p.kind === "fhir" ? `${p.resourceType}/${p.fhirId}` : it.id;
    const date = (it.date ?? "").slice(0, 10) || "0000-00-00";
    if (it.category === "allergy") {
      const status = it.status && !/active/i.test(it.status) ? ` (${it.status})` : "";
      docs.push(docFromLines(id, "Allergy list", date, header, ["Allergies", `${it.title}${status}`]));
    } else if (it.category === "medication") {
      const dose = it.doseText && !it.title.includes(it.doseText) ? ` ${it.doseText}` : "";
      const st = (it.status ?? "active").toLowerCase();
      if (STOPPED.has(st)) stopped.push({ line: `Discontinued: ${it.title}${dose} (${st})`, date });
      else active.push({ line: `${it.title}${dose}${st === "on-hold" ? " (on hold)" : ""}`, date });
    } else if (it.category === "document" || it.category === "problem") {
      const body = [it.title, ...(it.valueText ? it.valueText.split(/\r?\n/) : [])];
      docs.push(docFromLines(id, it.category === "problem" ? "Problem list" : "Clinical document", date, header, body));
    }
  }
  const newest = (xs: { date: string }[]) => xs.map((x) => x.date).sort().at(-1) ?? "0000-00-00";
  if (active.length > 0) docs.push(docFromLines("MedicationList/fhir", "Medication list", newest(active), header, ["MEDICATIONS", ...active.map((m) => m.line)]));
  if (stopped.length > 0) docs.push(docFromLines("MedicationStopped/fhir", "Medication list", newest(stopped), header, ["DISCONTINUED MEDICATIONS", ...stopped.map((m) => m.line)]));
  return { who, docs };
}

function ocrDocFor(ctx: PatientClinicalContext): ChartDoc | null {
  const ocr = ctx.ocrDocument;
  if (!ocr) return null;
  return docsFromOcrPages("OCR/" + ocr.filename, "Scanned document (OCR)", ocr.extractedAt.slice(0, 10), ocr.pages);
}

type SpecialtySnap = { patient: SnapshotPatient; evidence: readonly SnapshotEvidence[] };

/** Specialty snapshot panel, identical to the one pinned above the chat for that specialty view. */
function specialtyPanel(specialty: string, live?: LiveSpecialtyLookup, patient?: string): Promise<SafetyPanelView | null> | SafetyPanelView | null {
  const build = (snap: SpecialtySnap | undefined) => (snap ? specialtySafetyPanel(snap as Parameters<typeof specialtySafetyPanel>[0]) : null);
  const fallback = () => build((buildAllSpecialtySnapshots() as unknown as Record<string, SpecialtySnap>)[specialty]);
  if (live) {
    return live(specialty, patient)
      .then((snap) => build(snap ?? undefined) ?? fallback())
      .catch(() => fallback());
  }
  return fallback();
}

/** Optional live specialty snapshot lookup, registered server-side (hard-route-server.ts). */
export type LiveSpecialtyLookup = (specialty: string, patient?: string) => Promise<SpecialtySnap | null>;

/**
 * Which panel the caller pins above its chat. "chart" = the patient's Postgres safety-panel seed;
 * "specialty" (default when a snapshot is sent) = the specialty snapshot's evidence panel.
 */
export type SafetyPanelSource = "chart" | "specialty";

export type SafetyPanelRequest = {
  safetyPanelSource?: SafetyPanelSource;
  context: PatientClinicalContext;
  snapshot?: string;
  action?: string;
  liveSnapshot?: boolean;
  snapshotPatient?: string;
  loader?: SafetyPanelLoader;
  liveSpecialty?: LiveSpecialtyLookup;
};

function specialtyOf(snapshot?: string, action?: string): string | undefined {
  if (snapshot) return snapshot;
  if (action === "chest_pain_workup") return "chest-pain";
  if (action === "elderly_fall_workup") return "elderly-fall";
  if (action === "obgyn_summary") return "obgyn";
  if (action === "pediatric_summary") return "pediatrics";
  return undefined;
}

/** The same deterministic panel the sidebar pins above the chat, rebuilt on the server. */
export async function safetyPanelForRequest(req: SafetyPanelRequest): Promise<{ panel: SafetyPanelView; basis: "specialty-snapshot" | "postgres" | "request-context" }> {
  const specialty = req.safetyPanelSource === "chart" ? undefined : specialtyOf(req.snapshot, req.action);
  if (specialty) {
    const panel = await specialtyPanel(specialty, req.liveSnapshot === true ? (req.liveSpecialty ?? registeredLive ?? undefined) : undefined, req.snapshotPatient);
    if (panel) return { panel, basis: "specialty-snapshot" };
  }
  const ocr = ocrDocFor(req.context);
  const seed = await (req.loader ?? registeredLoader ?? noLoader)(req.context.patientId);
  if (seed) {
    return { panel: buildSafetyPanelView([...seed.docs, ...(ocr ? [ocr] : [])], seed.who, seed.chiefComplaint), basis: "postgres" };
  }
  const { who, docs } = docsFromContext(req.context);
  return { panel: buildSafetyPanelView([...docs, ...(ocr ? [ocr] : [])], who, null), basis: "request-context" };
}

// ---------------------------------------------------------------- answer

export type SafetyPanelAnswer = {
  answer: string;
  bullets: CitedBullet[];
  citations: ProviderCitation[];
  view: ProviderAnswerView;
  source: typeof DETERMINISTIC_SAFETY_SOURCE;
  safetyDomains: SafetyDomain[];
  identityWarning: string | null;
  safetyPanel: {
    source: typeof DETERMINISTIC_SAFETY_SOURCE;
    domains: SafetyDomain[];
    basis: string;
    aiUsed: false;
    identityWarning: string | null;
    chiefComplaint: string | null;
  };
  provider: { kind: "local-grounded"; label: string; model: string };
  generatedAt: string;
};

const DOMAIN_LABEL: Record<SafetyDomain, string> = { code_status: "Code status", allergies: "Allergies", medication_conflicts: "Medication conflicts" };

/** Maps a panel fact back to a context item so the citation pill opens the same source. */
function citeFor(f: PanelFact, ctx: PatientClinicalContext): ProviderCitation {
  const docId = f.source.replace(/ p\d+\.l\d+$/, "");
  const items: ClinicalSourceItem[] = [...(ctx.items ?? []), ...(ctx.ocrDocument?.extractedItems ?? [])];
  if (docId.startsWith("OCR/")) {
    const page = /p(\d+)\.l\d+$/.exec(f.source)?.[1];
    const hit = items.find((i) => i.provenance.kind === "ocr" && (!page || String(i.provenance.page) === page));
    if (hit) return { itemId: hit.id, label: hit.citationLabel };
  } else {
    const fhirId = docId.split("/").slice(1).join("/");
    const hit = items.find((i) => i.provenance.kind === "fhir" && (i.provenance.fhirId === fhirId || (docId.startsWith("Medication") && i.category === "medication")));
    if (hit) return { itemId: hit.id, label: hit.citationLabel };
  }
  return { itemId: "panel:" + f.source, label: f.source };
}

const dedupe = (cs: ProviderCitation[]) => [...new Map(cs.map((c) => [c.itemId, c])).values()];

export function answerFromSafetyPanel(
  domains: SafetyDomain[],
  panel: SafetyPanelView,
  basis: string,
  ctx: PatientClinicalContext,
): SafetyPanelAnswer {
  const rows: ProviderRow[] = [];
  const headlines: string[] = [];
  let alert = false;

  if (domains.includes("code_status")) {
    const facts = panel.codeStatus.facts;
    headlines.push(facts.length > 0 ? `Code status: ${facts[0]!.text}` : "Code status: not documented");
    if (facts.length === 0) rows.push({ title: "Code status", detail: "Not documented in the available chart.", citations: [] });
    for (const f of facts) rows.push({ title: f.text, date: f.date || undefined, detail: "Code status", citations: [citeFor(f, ctx)] });
    if (panel.codeStatus.conflict) {
      alert = true;
      rows.push({ badge: "Changed", title: "Code status conflict", detail: panel.codeStatus.conflict, citations: facts.map((f) => citeFor(f, ctx)) });
    }
  }

  if (domains.includes("allergies")) {
    const facts = panel.allergies.facts;
    const real = facts.filter((f) => !/\b(?:nkda|nka|no known (?:drug |medication )?allerg(?:y|ies)|none known|no allerg(?:y|ies))\b/i.test(f.text));
    headlines.push(real.length > 0 ? `Allergies: ${real.map((f) => f.text).slice(0, 3).join("; ")}${real.length > 3 ? `; +${real.length - 3} more` : ""}` : facts.length > 0 ? `Allergies: ${facts[0]!.text}` : "Allergies: none documented");
    if (real.length > 0) alert = true;
    if (facts.length === 0) rows.push({ title: "Allergies", detail: "None documented in the available chart.", citations: [] });
    for (const f of facts) rows.push({ title: f.text, date: f.date || undefined, detail: "Allergy", citations: [citeFor(f, ctx)] });
    if (panel.allergies.conflict) {
      alert = true;
      rows.push({ badge: "Changed", title: "Allergy conflict", detail: panel.allergies.conflict, citations: facts.map((f) => citeFor(f, ctx)) });
    }
  }

  if (domains.includes("medication_conflicts")) {
    const cs = panel.medications.conflicts;
    headlines.push(cs.length > 0 ? `Medication conflicts: ${cs.length} flagged` : "Medication conflicts: none flagged");
    if (cs.length > 0) alert = true;
    if (cs.length === 0) rows.push({ title: "Medication conflicts", detail: "No medication conflicts flagged in the available records.", citations: [] });
    for (const c of cs) {
      const cites = [...(c.current ? [c.current] : []), ...c.others].map((f) => citeFor(f, ctx));
      const detail = [c.current ? `Current list: ${c.current.text}` : "Not on the current list", ...c.others.map((o) => `Other record${o.date ? ` (${o.date})` : ""}: ${o.text}`)].join(" · ");
      rows.push({ badge: "Changed", title: c.drug, detail, citations: cites });
    }
  }

  const lines: string[] = [];
  if (panel.identityWarning !== null) lines.push("Identity warning: " + panel.identityWarning);
  lines.push("Answered from the deterministic safety panel (no AI). Verify against the source records.");

  const citations = dedupe(rows.flatMap((r) => r.citations));
  const headline = headlines.join(" · ");
  const bullets: CitedBullet[] = rows.map((r) => ({ text: [r.title, r.date, r.detail].filter(Boolean).join(" · "), citations: r.citations }));
  const answer = [headline, ...rows.map((r) => `• ${[r.title, r.date, r.detail].filter(Boolean).join(" · ")}`), ...lines].join("\n");
  return {
    answer,
    bullets,
    citations,
    view: { headline, tone: alert ? "alert" : "default", qualifier: domains.map((d) => DOMAIN_LABEL[d]).join(", ") + " · no AI", lines, rows, citations },
    source: DETERMINISTIC_SAFETY_SOURCE,
    safetyDomains: domains,
    identityWarning: panel.identityWarning,
    safetyPanel: {
      source: DETERMINISTIC_SAFETY_SOURCE,
      domains,
      basis,
      aiUsed: false,
      identityWarning: panel.identityWarning,
      chiefComplaint: panel.chiefComplaint,
    },
    provider: { kind: "local-grounded", label: "Safety Panel · Deterministic (No AI)", model: "deterministic-safety-panel-v1" },
    generatedAt: new Date().toISOString(),
  };
}

/** Returns the deterministic safety-panel answer when the question is a high-risk safety question, else null. */
export async function routeSafetyQuestion(params: {
  question: string;
  action?: string;
  context: PatientClinicalContext;
  snapshot?: string;
  liveSnapshot?: boolean;
  snapshotPatient?: string;
  safetyPanelSource?: SafetyPanelSource;
  loader?: SafetyPanelLoader;
}): Promise<SafetyPanelAnswer | null> {
  const domains = detectSafetyDomains(params.question, params.action);
  if (domains.length === 0) return null;
  const { panel, basis } = await safetyPanelForRequest(params);
  return answerFromSafetyPanel(domains, panel, basis, params.context);
}
