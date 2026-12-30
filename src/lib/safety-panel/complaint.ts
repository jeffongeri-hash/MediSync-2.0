// Extra facts that are pulled only when today's chief complaint, or the question itself, calls for them.
// The two tables below are clinical choices. A clinician should review them before use.
import type { Block } from "./chart-search";

export type Topic = "inr" | "kidney" | "cardiac_implant" | "joint_implant" | "pregnancy" | "blood_type";
export interface Fact { doc_id: string; page: number; line: number; date: string; type: string; text: string }
export interface TopicFact extends Fact { topic: Topic }

export const TOPIC_LABEL: Record<Topic, string> = {
  inr: "INR", kidney: "Kidney function", cardiac_implant: "Heart implants and stents", joint_implant: "Joint and bone implants", pregnancy: "Pregnancy", blood_type: "Blood type, Rh and antibodies",
};

export interface ComplaintGroup { id: string; label: string; match: RegExp; pulls: Topic[] }
export const COMPLAINT_GROUPS: ComplaintGroup[] = [
  { id: "vaginal_bleeding", label: "Vaginal bleeding or pregnancy problem", match: /vaginal (?:bleed|spotting|hemorrhage)|\bvag\.? bleed|\bvb\b|miscarriage|ectopic|heavy (?:period|menses)|pregnan|contractions|postpartum (?:bleed|hemorrhage|vaginal bleed)|missed period|\b(?:preterm |pre-term )?labou?r\b|preeclampsia|pre-eclampsia|\bsab\b|threatened abortion|decreased fetal movement|hyperemesis|\bpprom\b|\bspotting\b/i, pulls: ["pregnancy", "blood_type", "inr"] },
  { id: "chest_pain", label: "Chest pain or shortness of breath", match: /chest (?:pain|pressure|tightness|discomfort)|\bcp\b(?!\s*\(?\s*cerebral)|angina|\bsob\b|short(?:ness)? of breath|dyspnea|trouble breathing|difficulty breathing|\bdoe\b|wheezing|\bstemi\b|\bnstemi\b|\bacs\b|heart attack|\bafib\b|atrial fib/i, pulls: ["cardiac_implant", "inr", "kidney"] },
  { id: "syncope", label: "Fainting or palpitations", match: /syncop|\bfaint(?:ed|ing|s)?\b(?!\s+(?:rash|erythema|line|macul))|passed out|black(?:ed)? out|\bloc\b|loss of consciousness|palpitation|racing heart|heart racing/i, pulls: ["cardiac_implant", "inr", "kidney"] },
  { id: "stroke", label: "Stroke symptoms", match: /(?<!heat[- ])\bstroke\b|\btia\b|facial droop|facial numbness|slurred speech|dysarthria|aphasia|(?:one|left|right)[- ]sided? (?:weak|numb)|(?:arm|leg) weakness|unable to speak|\bcva\b(?!\s+tenderness)/i, pulls: ["inr", "kidney", "cardiac_implant"] },
  { id: "bleeding", label: "Bleeding", match: /black stool|melena|bloody stool|bloody diarrhea|rectal bleed|vomiting blood|hematemesis|coffee.ground|gi bleed|\b[ul]?gib\b|\bbrbpr\b|bright red blood|hematochezia|hemoptysis|nose ?bleed|epistaxis|hematuria|blood in (?:stool|urine)|(?<!vaginal )(?<!vag\. )(?<!postpartum )\bbleed(?:ing)?\b|h(?:a)?emorrhag|\bich\b|\bsdh\b|brain bleed|postmenopausal bleeding|bleeding gums|supratherapeutic inr|\bcoumadin\b|blood thinner/i, pulls: ["inr", "blood_type", "kidney"] },
  { id: "injury", label: "Fall, injury or head trauma", match: /\bfalls?\b(?!\s+(?:of\s+)?(?:19|20)\d{2}\b)|\bfell\b|\bglf\b|ground[- ]level|(?<!emotional |psychological |psychologic |mental )\btrauma\b|\bmv[ca]\b|motor vehicle (?:collision|accident|crash)|car (?:accident|crash)|head injury|hit (?:her|his|their)? ?head|fractur|\bfx\b|broken (?:hip|bone|arm|leg|wrist|ankle)|lacerat|\blac\b|\bgsw\b|gunshot|assault/i, pulls: ["inr", "joint_implant", "pregnancy", "blood_type"] },
  { id: "abdominal_pain", label: "Abdominal, pelvic or flank pain", match: /(?:abd(?:ominal|omen)?\.?|belly|stomach|pelvic|flank|epigastric|suprapubic|[rl][ul]q) (?:pain|cramp|ache)|\babd\.? pain\b|stomach ?ache|kidney stone/i, pulls: ["kidney", "pregnancy"] },
  { id: "joint", label: "Joint pain or swelling", match: /(?:knee|hip|shoulder|joint|ankle|wrist) (?:pain|swell|swollen)|swollen (?:knee|hip|joint)/i, pulls: ["joint_implant", "inr", "kidney"] },
  { id: "kidney", label: "Kidney problem or contrast", match: /\baki\b|acute kidney|renal (?:failure|insufficiency|impairment)|\bckd\b|chronic kidney|elevated creatinine|\bcontrast\b|dialysis|oliguria|hyperkalemia|nephrolithiasis|renal colic/i, pulls: ["kidney"] },
  { id: "implant_check", label: "MRI, device or implant check", match: /\bmri\b|magnetic resonance|pacemaker|\b(?:a?icd|aicd)\b|defibrillator|device check|joint replacement|\b(?:tka|tha)\b|hardware/i, pulls: ["cardiac_implant", "joint_implant", "kidney"] },
  { id: "surgery_blood", label: "Surgery, transfusion or anemia", match: /\bpre-?op(?:erative)?\b|preoperative|scheduled (?:for )?surgery|\btransfusion|\banemi[ac]\b|low h(?:a)?emoglobin|low hgb/i, pulls: ["blood_type", "inr"] },
];

const ASKS: Record<Topic, RegExp> = {
  inr: /\binr\b|\bpt\/inr\b/i,
  kidney: /\bkidney function|renal function|\be?gfr\b|\bcreatinine\b|\bcr\b/i,
  cardiac_implant: /pacemaker|\ba?icd\b|defibrillator|stent|\bimplant|hardware/i,
  joint_implant: /\bimplant|hardware|prosthe|artificial (?:knee|hip|joint)/i,
  pregnancy: /pregnan|\bhcg\b|gestation|\blmp\b/i,
  blood_type: /\brh\b|blood type|rhogam|antibod/i,
};

const FAMILY = /\b(?:family history|fhx|fh)\b[^,;.]*|\b(?:mother|father|mom|dad|brother|sister|sibling|parent|grandmother|grandfather|maternal|paternal)\b[^,;.]*/gi;
/** A negation that comes before the matched words, inside the same clause. */
const NEG_BEFORE = /\b(?:no|not|denies|denied|denying|without|negative(?: for)?|ruled out|rule out|r\/o|never)\b/i;
/** A negation written after the matched words: "pregnancy ruled out", "pregnancy test negative". */
const NEG_AFTER = /^[\s\w/()-]{0,24}?\b(?:ruled out|negative|neg\b|excluded)/i;

/** Clauses of today's complaint, with family history removed. Denials are scoped to their own clause. */
export function complaintClauses(chiefComplaint: string | undefined): string[] {
  return (chiefComplaint ?? "")
    .replace(FAMILY, " ")
    .split(/[,;]|\bbut\b|\bwith\b|\band\b(?=\s+(?:no|denies|not)\b)/i)
    .map((c) => c.trim())
    .filter(Boolean);
}

/** Groups named in the complaint. Things the patient denies, and family history, do not count. No match gives an empty list. */
export function complaintGroups(chiefComplaint: string | undefined): ComplaintGroup[] {
  const clauses = complaintClauses(chiefComplaint);
  return COMPLAINT_GROUPS.filter((g) =>
    clauses.some((clause) => {
      const rx = new RegExp(g.match.source, g.match.flags.includes("g") ? g.match.flags : g.match.flags + "g");
      for (const m of clause.matchAll(rx)) {
        const at = m.index ?? 0;
        if (NEG_BEFORE.test(clause.slice(0, at))) continue;
        if (NEG_AFTER.test(clause.slice(at + m[0].length))) continue;
        return true;
      }
      return false;
    }),
  );
}
export function topicsFor(chiefComplaint: string | undefined, question = ""): Topic[] {
  const all = complaintGroups(chiefComplaint).flatMap((g) => g.pulls);
  for (const t of Object.keys(ASKS) as Topic[]) if (ASKS[t].test(question)) all.push(t);
  return [...new Set(all)];
}

const NOT_THERE = /\b(?:no|denies|without|never had|not a candidate for|declin\w+|family history|father|mother|brother|sister|consider\w*|discuss\w*|candidate for)\b/i;
/** Planned or future procedures are not implants the patient already has. */
const FUTURE = /\b(?:scheduled|planned|plan for|upcoming|will (?:have|undergo|need)|to undergo|awaiting|pending|next (?:week|month|year)|candidate for|referred for|recommend\w*)\b/i;
const NEG_PREGNANCY = /\b(?:not|no longer)\s+pregnant\b|pregnan\w*\s+(?:test\s+)?(?:negative|ruled out)|negative (?:urine |serum )?(?:pregnancy|hcg)|\bhcg\b[^\n]{0,20}(?:negative|<\s*\d)|pregnancy ruled out|not pregnant/i;
// Each rule keeps the newest line that matches. "many" keeps one per different match, for things that stay true for life.
const FIND: Record<Topic, { rx: RegExp; many?: boolean; skip?: RegExp; keep?: boolean }[]> = {
  inr: [{ rx: /\bINR\b(?! goal| target| range)[^\d\n]{0,14}\d(?:\.\d+)?/i, skip: /goal|target/i }],
  kidney: [
    { rx: /\be?gfr\b[^\d\n]{0,30}\d/i },
    { rx: /\bcreatinine\b[^\d\n]{0,24}\d/i, skip: /ratio|criterion|or higher|clearance if|urine/i },
    { rx: /\bCr\b\s*[:=]?\s*\d+(?:\.\d+)?/, skip: /ratio|clearance|urine/i },
  ],
  cardiac_implant: [{ rx: /pacemaker|defibrillator|\ba?icd\b(?!-)|\bppm\b|\bstents?\b|\bdes\b (?:to|in)\b|(?:mechanical|bioprosthetic|prosthetic) .{0,12}valve|\btavr\b|\blvad\b|watchman/i, many: true, skip: NOT_THERE }],
  joint_implant: [{ rx: /(?:left|right|bilateral)?\s*(?:total )?(?:knee|hip|shoulder) (?:arthroplasty|replacement)|\b(?:tka|tha)\b|intramedullary|\borif\b|(?:plate|screws?|rod) (?:and|in|fixation)|spinal (?:hardware|fusion|rod|instrumentation)|(?:spine|spinal|lumbar|cervical)[^\n]{0,20}hardware|hardware[^\n]{0,20}(?:spine|spinal|lumbar|cervical)|\bhardware\b/i, many: true, skip: NOT_THERE }],
  pregnancy: [{ rx: /\bhcg\b|pregnancy test|\bpregnant\b|gestation|\bg\d+ ?p\d+|\blmp\b|\bedd\b/i, keep: true }, { rx: /hysterectomy|tubal ligation|postmenopausal|menopause/i }],
  blood_type: [
    // Case-sensitive group letters, so "Pregnancy test a positive" is never read as blood type A positive.
    { rx: /\b(?:AB|A|B|O)\s?[+-](?![\w])|\b(?:AB|A|B|O) ?(?:pos|neg)(?:itive|ative)?\b|\bRh\b|blood type|\bABO\b/ },
    { rx: /anti-[A-Za-z]{1,4}\b|antibody screen|alloantibod|-negative red cells/i, many: true },
  ],
};

/** Newest first. A topic with nothing in the chart gives no facts, so the panel can say "not found" instead of guessing. */
export function topicFacts(blocks: Block[], topics: Topic[]): TopicFact[] {
  if (topics.length === 0) return [];
  const newest = [...blocks].sort((a, b) => b.doc.date.localeCompare(a.doc.date) || b.doc.doc_id.localeCompare(a.doc.doc_id));
  const out: TopicFact[] = [];
  const push = (topic: Topic, b: Block, i: number, text: string) => {
    const line = b.section.line_start + i;
    if (!out.some((f) => f.topic === topic && f.doc_id === b.doc.doc_id && f.page === b.section.page && f.line === line))
      out.push({ topic, doc_id: b.doc.doc_id, page: b.section.page, line, date: b.doc.date, type: b.doc.type, text: text.replace(/\s+/g, " ").trim() });
  };
  for (const topic of topics)
    for (const { rx, many, skip, keep } of FIND[topic]) {
      const seen = new Set<string>();
      let newestNegative: { b: Block; i: number; text: string } | null = null;
      let positive: { b: Block; i: number; text: string } | null = null;
      let foundPositive = false;
      search: for (const b of newest)
        for (const [i, text] of b.lines.entries()) {
          if (i === 0 && b.lines.length > 1) continue;
          const m = rx.exec(text);
          if (!m || skip?.test(text)) continue;
          if (topic === "cardiac_implant" || topic === "joint_implant") {
            if (FUTURE.test(text) && !/\b(?:placed|implanted|s\/p|status post|history of|has (?:a|an)|in place|present)\b/i.test(text)) continue;
          }
          if (keep && NEG_PREGNANCY.test(text)) {
            newestNegative ??= { b, i, text };
            continue;
          }
          if (keep && !foundPositive) { foundPositive = true; positive = { b, i, text }; }
          const key = m[0].toLowerCase().replace(/total|[^a-z]/g, "");
          if (seen.has(key)) continue;
          seen.add(key);
          push(topic, b, i, text);
          if (!many || seen.size >= 5) break search;
        }
      // A later negative pregnancy test never hides an earlier positive hCG: show both, newest first.
      if (keep && newestNegative && positive && newestNegative.b.doc.date >= positive.b.doc.date) {
        const neg = newestNegative;
        const idx = out.findIndex((f) => f.topic === topic && f.doc_id === positive!.b.doc.doc_id && f.text === positive!.text.replace(/\s+/g, " ").trim());
        const fact: TopicFact = { topic, doc_id: neg.b.doc.doc_id, page: neg.b.section.page, line: neg.b.section.line_start + neg.i, date: neg.b.doc.date, type: neg.b.doc.type, text: neg.text.replace(/\s+/g, " ").trim() };
        if (!out.some((f) => f.topic === topic && f.doc_id === fact.doc_id && f.line === fact.line && f.page === fact.page)) out.splice(idx < 0 ? out.length : idx, 0, fact);
      } else if (keep && newestNegative && !positive) {
        push(topic, newestNegative.b, newestNegative.i, newestNegative.text);
      }
    }
  return out;
}

/** The complaint written in a record from today's visit. Older visits are never used, because their complaint is not today's. */
export function complaintFromVisit(blocks: Block[], visitDate: string): string | undefined {
  const b = blocks.find((x) => x.doc.date === visitDate && /^(?:CHIEF_COMPLAINT|CC|PRESENTING_COMPLAINT|REASON_FOR_VISIT)$/.test(x.section.name));
  return b?.lines.slice(1).join(" ").trim() || undefined;
}
