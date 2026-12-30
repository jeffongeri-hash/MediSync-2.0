// Missing-data abstention for the deterministic FHIR/OCR sidebar engine.
// A free-text question is answered from chart records only when a content term (or a known
// clinical synonym) of the question genuinely appears in a record. Otherwise the engine abstains
// with "Not documented in the available chart." instead of returning loosely matched records.
// Synthetic data only.
import type { CitedBullet } from "./clinical-ai";
import type { ClinicalSourceItem, PatientClinicalContext } from "./clinical-chart";

export const NOT_DOCUMENTED = "Not documented in the available chart.";

export type GroundedAnswer = {
  answer: string;
  bullets: CitedBullet[];
  citations: { itemId: string; label: string }[];
};

const STOPWORDS = new Set(
  (
    "the a an and or of for to in on at by with from about this that these those there here is are was were be been being " +
    "do does did done has have had can could would should will shall may might must not no any all what which who whom whose " +
    "when where why how please tell show shows showed shown give get got me my our your his her their its it patient patients " +
    "chart charts record records recorded result results finding findings report reports reported value values latest last most " +
    "recent recently current currently prior previous previously past history hx known documented available list listed status " +
    "summary summarize over across since during after before into than then also just only ever still up out off per via " +
    "level levels test tests tested testing study studies performed date dates time been s"
  ).split(/\s+/),
);

/** Clinical synonyms / abbreviations so question wording can match chart wording. */
export const SYNONYMS: Record<string, string[]> = {
  hgb: ["hemoglobin", "haemoglobin"],
  hemoglobin: ["hgb", "haemoglobin"],
  a1c: ["hba1c", "glycated"],
  hba1c: ["a1c", "glycated"],
  mri: ["magnetic resonance"],
  ct: ["computed tomography"],
  cta: ["ct angiography", "computed tomography angiogra"],
  cxr: ["chest x-ray", "chest xray", "chest radiograph"],
  xray: ["x-ray", "radiograph"],
  "x-ray": ["xray", "radiograph"],
  echo: ["echocardiogram", "echocardiography", "tte"],
  echocardiogram: ["echo", "tte", "transthoracic"],
  lvef: ["ejection fraction"],
  cath: ["catheterization", "catheterisation", "angiography"],
  bnp: ["nt-probnp", "natriuretic"],
  afib: ["atrial fibrillation"],
  ekg: ["ecg", "electrocardiogram"],
  ecg: ["ekg", "electrocardiogram"],
  ultrasound: ["sonogram", "sonography"],
  stroke: ["cerebrovascular", "cva"],
  diabetes: ["diabetic", "dm"],
  htn: ["hypertension"],
  cad: ["coronary artery disease"],
  chf: ["heart failure"],
  copd: ["chronic obstructive"],
  ckd: ["chronic kidney"],
  glucose: ["blood sugar"],
  potassium: ["k+"],
  sodium: ["na+"],
  creatinine: ["cr"],
  platelets: ["platelet"],
  wbc: ["leukocytes"],
  colonoscopy: ["colonoscopic"],
  endoscopy: ["egd", "endoscopic"],
  egd: ["endoscopy", "gastroscopy"],
  mammogram: ["mammography"],
  biopsy: ["biopsies"],
};

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9+\-\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Content terms of a question (stopwords and very short tokens removed). */
export function questionContentTerms(question: string): string[] {
  const toks = normalize(question).split(" ").filter(Boolean);
  const out: string[] = [];
  for (const t of toks) {
    const bare = t.replace(/^-+|-+$/g, "");
    if (!bare || STOPWORDS.has(bare)) continue;
    if (bare.length < 2) continue;
    if (/^\d+$/.test(bare)) continue;
    if (!out.includes(bare)) out.push(bare);
  }
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whole-word (or whole-phrase) match, allowing a simple plural. */
function containsTerm(hay: string, term: string): boolean {
  const t = escapeRe(term);
  const re = new RegExp(`(^|[^a-z0-9])${t}(s|es)?([^a-z0-9]|$)`, "i");
  return re.test(hay);
}

function termVariants(term: string): string[] {
  const v = [term, ...(SYNONYMS[term] ?? [])];
  if (term.endsWith("s") && term.length > 3) v.push(term.slice(0, -1));
  return v;
}

export function itemText(i: ClinicalSourceItem): string {
  return normalize(`${i.title} ${i.drugName ?? ""} ${i.valueText ?? ""} ${i.citationLabel ?? ""}`);
}

/**
 * Terms that identify the asked concept. "hemoglobin a1c" is an A1c question, so plain
 * "hemoglobin" must not count as a match.
 */
export function conceptTerms(question: string): string[] {
  let terms = questionContentTerms(question);
  const q = normalize(question);
  if (/\b(a1c|hba1c)\b/.test(q)) terms = terms.filter((t) => t !== "hemoglobin" && t !== "hgb" && t !== "haemoglobin");
  return terms;
}

export type RelevanceMatch = { item: ClinicalSourceItem; score: number; matched: string[] };

/** Scores items by whole-word matches of the question's concept terms (plus synonyms). */
export function relevantItems(question: string, items: readonly ClinicalSourceItem[]): RelevanceMatch[] {
  const terms = conceptTerms(question);
  if (terms.length === 0) return [];
  const scored: RelevanceMatch[] = [];
  for (const item of items) {
    const hay = itemText(item);
    const matched: string[] = [];
    for (const term of terms) {
      if (termVariants(term).some((v) => containsTerm(hay, normalize(v)))) matched.push(term);
    }
    if (matched.length > 0) scored.push({ item, score: matched.length, matched });
  }
  // Require the most specific match: if the question has several concept terms and some item
  // matches more than one, keep only items that match the best count when the best is > 1.
  const best = Math.max(0, ...scored.map((s) => s.score));
  const kept = best > 1 ? scored.filter((s) => s.score === best) : scored;
  return kept.sort((a, b) => b.score - a.score || (b.item.date ?? "").localeCompare(a.item.date ?? ""));
}

const CATEGORY_LABEL: Record<ClinicalSourceItem["category"], string> = {
  lab: "labs",
  document: "reports & procedures",
  medication: "medications",
  problem: "problems",
  allergy: "allergies",
};

function describeAsked(question: string): string {
  const terms = conceptTerms(question);
  return terms.length ? terms.join(" ") : "the requested information";
}

/** Provider-first abstention: says not documented, names what was asked, lists record types that are available. */
export function abstentionAnswer(
  question: string,
  items: readonly ClinicalSourceItem[],
  opts: { availableNote?: string } = {},
): GroundedAnswer {
  const counts = new Map<string, number>();
  for (const i of items) {
    const label = CATEGORY_LABEL[i.category] ?? "records";
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const avail =
    opts.availableNote ??
    (counts.size
      ? [...counts.entries()].map(([k, n]) => `${k} (${n})`).join(", ")
      : "none");
  const asked = describeAsked(question);
  return {
    answer: `${NOT_DOCUMENTED} No record matching “${asked}” was found.`,
    bullets: [
      {
        text: `Available in this chart: ${avail}. Nothing was inferred for the missing item.`,
        citations: [],
      },
    ],
    citations: [],
  };
}

export function allChartItems(ctx: PatientClinicalContext): ClinicalSourceItem[] {
  return [...(ctx.items ?? []), ...(ctx.ocrDocument?.extractedItems ?? []), ...(ctx.destinationItems ?? [])];
}
