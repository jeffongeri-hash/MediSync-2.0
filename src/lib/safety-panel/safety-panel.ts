// The safety panel: code status, allergies and medication conflicts straight from the records, with no AI in between.
// It never decides which record is right. When records disagree it shows each one and says so.
import { DOSE_CHANGE, DOSED, drugOf, HALT, names, PROSE_ALLERGY, REACTION, safetyExcerpts, usableChart, type ChartDoc, type Excerpt, type PatientIdentity } from "./chart-search";
import { hiddenPagesWarning } from "./build-prompt";
import { complaintFromVisit, complaintGroups, topicFacts, topicsFor, TOPIC_LABEL, type Fact, type Topic } from "./complaint";

export interface PanelPart { facts: Fact[]; conflict: string | null }
/** One drug whose records differ: the line on the newest list, or null when it is not there, and every line that differs. */
export interface DrugConflict { drug: string; current: Fact | null; others: Fact[] }
export interface SafetyPanel {
  codeStatus: PanelPart;
  allergies: PanelPart;
  medications: { list: Fact[]; conflicts: DrugConflict[] };
  /** Null when there is no complaint today, or it matches no group. */
  complaint: { text: string; groups: string[]; topics: { topic: Topic; label: string; facts: Fact[] }[] } | null;
  identityWarning: string | null;
}

// ---------- shared ----------
const FAMILY = /\b(?:mother|father|mom|dad|brother|sister|sibling|family history|fhx|maternal|paternal|grandmother|grandfather|husband|wife|spouse)\b/i;

// ---------- code status ----------
export type CodeKind = "full" | "dnr" | "dni" | "comfort" | "limited" | "dnh" | "revoked";
const CODE_KINDS: [CodeKind, RegExp][] = [
  ["revoked", /\b(?:dnr|dnar|dni|code status|do not resuscitate)\b[^\n]{0,30}\b(?:revoked|rescinded|reversed)\b|\brevoked\b[^\n]{0,20}\b(?:dnr|dnar|dni)\b/i],
  ["full", /\bfull code\b|\battempt (?:resuscitation|cpr)\b/i],
  ["dnr", /\b(?:dnr|dnar|do not (?:attempt )?resuscitat\w*|allow natural death|no cpr|no code|no resuscitation|not for resuscitation)\b/i],
  ["dni", /\b(?:dni|do not intubate|no intubation)\b/i],
  ["comfort", /\b(?:comfort (?:measures|care)|comfort-focused|comfort focused|cmo|hospice)\b/i],
  ["limited", /\b(?:selective treatment|limited (?:treatment|interventions?|code)|partial code|limited resuscitation)\b/i],
  ["dnh", /\b(?:dnh|do not hospitali[sz]e)\b/i],
];
/** Kinds of code status a line states. "Not full code" is not full code; a revoked DNR is a revocation, not a DNR. */
export function codeKinds(text: string): CodeKind[] {
  if (FAMILY.test(text)) return [];
  const kinds = CODE_KINDS.filter(([, rx]) => rx.test(text)).map(([k]) => k);
  const out = kinds.filter((k) => {
    if (k === "full" && /\bnot\s+(?:a\s+)?full code\b|\bnot\s+(?:for\s+)?attempt (?:resuscitation|cpr)/i.test(text)) return false;
    if ((k === "dnr" || k === "dni") && kinds.includes("revoked")) return false;
    return true;
  });
  if (/\bnot\s+(?:a\s+)?full code\b/i.test(text) && out.length === 0) out.push("limited");
  return out;
}
const LIMITING: CodeKind[] = ["dnr", "dni", "comfort", "limited", "dnh"];
const KIND_LABEL: Record<CodeKind, string> = { full: "Full code", dnr: "DNR", dni: "DNI", comfort: "Comfort care / hospice", limited: "Limited / partial code", dnh: "Do not hospitalize", revoked: "DNR revoked" };

function codeConflict(code: Fact[], asOf: string): string | null {
  const kinds = new Map<CodeKind, Fact[]>();
  for (const f of code) for (const k of codeKinds(f.text)) kinds.set(k, [...(kinds.get(k) ?? []), f]);
  const notes: string[] = [];
  const present = [...kinds.keys()];
  const limits = present.filter((k) => LIMITING.includes(k));
  if (present.includes("full") && limits.length > 0) notes.push("Full code vs " + limits.map((k) => KIND_LABEL[k]).join(", "));
  if (present.includes("revoked")) {
    const revokedDate = kinds.get("revoked")!.map((f) => f.date).sort().at(-1)!;
    const before = limits.filter((k) => kinds.get(k)!.some((f) => f.date <= revokedDate));
    if (before.length > 0) notes.push(before.map((k) => KIND_LABEL[k]).join(", ") + " vs later revocation");
  }
  // Two different limits (for example DNR and comfort care) are shown together so a clinician can confirm the current goal.
  const distinctLimits = limits.filter((k) => k !== "dni");
  if (distinctLimits.length > 1) notes.push(distinctLimits.map((k) => KIND_LABEL[k]).join(" vs "));
  const parts: string[] = [];
  if (notes.length > 0) parts.push("Records disagree on code status (" + [...new Set(notes)].join("; ") + "). Confirm with the patient or their decision maker.");
  const newest = code.map((f) => f.date).filter((d) => d && d !== "0000-00-00").sort().at(-1);
  if (newest && asOf && (Date.parse(asOf) - Date.parse(newest)) / 864e5 > 730) parts.push("Newest code status on file is from " + newest + ", more than 2 years ago. Confirm it is still current.");
  return parts.length > 0 ? parts.join(" ") : null;
}

// ---------- allergies ----------
const NONE = /\b(?:nkda|nka|no known (?:drug |medication )?allerg(?:y|ies)|none known|no allerg(?:y|ies))\b/i;
const RESOLVED = /\b(?:resolved|inactive|entered[- ]in[- ]error|refuted)\b/i;
/** Synthea problem-list and narrative lines that name no allergen. */
const ALLERGY_NOISE = /allergic disposition|history of acute allergic reaction|^acute allergic reaction \(disorder\)\.?$|presenting with acute allergic reaction/i;

// ---------- medications ----------
const cleanMedText = (s: string) =>
  s
    .replace(/^\s*(?:abuse[- ]deterrent\s+)?\d+\s*hr\s+/i, "")
    .replace(/^\s*abuse[- ]deterrent\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
const NOT_A_DRUG = /^(?:sodium fluoride|fluoride|sodium|discontinued|stopped|hold|increase|decrease|hr)$/i;
const ACTION = /^(?:discontinued|stop(?:ped)?|hold|held|increase[d]?|decrease[d]?|reduce[d]?|restart(?:ed)?|resume[d]?|continue[d]?|start(?:ed)?|change[d]?)(?:\s*:)?\s+/i;
/** Drug name of a medication line, with insulin products kept apart (insulin glargine vs insulin lispro). */
export function medDrug(line: string): string {
  // Synthea product codes ("NDA020800 0.3 ML Epinephrine ...") are not the drug name.
  let t = cleanMedText(line).replace(/^[-*\d.)\s]+/, "").replace(/^[A-Z]{2,4}\d{4,}\s+(?:\d+(?:\.\d+)?\s*ML\s+)?/i, "");
  t = t.replace(ACTION, "").replace(/^(?:medication\s*)?:\s*/i, "");
  const insulin = /\binsulin\s+(\w+)/i.exec(t);
  if (insulin && !/^(?:isophane|human)$/i.test(insulin[1]!)) return "insulin " + insulin[1]!.toLowerCase();
  if (insulin) return "insulin";
  return drugOf(t);
}
const BASAL = /\b(?:glargine|detemir|degludec|lantus|basaglar|toujeo|levemir|tresiba|basal)\b/i;
const BOLUS = /\b(?:lispro|aspart|glulisine|humalog|novolog|apidra|regular|novolin r|humulin r|prandial|mealtime)\b/i;
const basalBolus = (a: string, b: string) => (BASAL.test(a) && BOLUS.test(b)) || (BOLUS.test(a) && BASAL.test(b));

const ANTICOAG = /\b(?:apixaban|rivaroxaban|dabigatran|edoxaban|warfarin|coumadin|enoxaparin|lovenox|heparin|fondaparinux|eliquis|xarelto|pradaxa)\b/i;
const ANTIPLATELET = /\b(?:clopidogrel|plavix|ticagrelor|brilinta|prasugrel|effient|aspirin|asa)\b/i;
const NSAID = /\b(?:ibuprofen|naproxen|diclofenac|ketorolac|meloxicam|celecoxib|indomethacin|advil|motrin|aleve)\b/i;
const ACE = /\b(?:lisinopril|enalapril|ramipril|benazepril|captopril|quinapril|fosinopril|perindopril|trandolapril)\b/i;
const ARB = /\b(?:losartan|valsartan|irbesartan|olmesartan|candesartan|telmisartan|azilsartan)\b/i;
const QT = /\b(?:amiodarone|sotalol|dofetilide|dronedarone|citalopram|escitalopram|haloperidol|ziprasidone|ondansetron|methadone|azithromycin|levofloxacin|ciprofloxacin|moxifloxacin|fluconazole|clarithromycin|erythromycin)\b/i;

function classConflicts(list: Fact[]): DrugConflict[] {
  const out: DrugConflict[] = [];
  const active = list.filter((f) => !/\b(?:on hold|held|discontinued|stopped)\b/i.test(f.text) && !/sodium fluoride/i.test(f.text));
  const pick = (rx: RegExp) => active.filter((f) => rx.test(f.text));
  const add = (label: string, x: Fact, y: Fact) => {
    if (out.some((c) => c.drug === label && ((c.current === x && c.others[0] === y) || (c.current === y && c.others[0] === x)))) return;
    out.push({ drug: label, current: x, others: [y] });
  };
  const pairs = (xs: Fact[], ys: Fact[], label: string, sameList: boolean) => {
    for (const x of xs) for (const y of ys) {
      if (x === y) continue;
      if (sameList && xs.indexOf(y) <= xs.indexOf(x)) continue;
      if (sameList && medDrug(x.text) === medDrug(y.text)) continue;
      add(label, x, y);
    }
  };
  const anticoag = pick(ANTICOAG);
  pairs(anticoag, anticoag, "duplicate anticoagulant", true);
  const ace = pick(ACE), arb = pick(ARB);
  pairs(ace, arb, "ACE inhibitor + ARB", false);
  pairs(ace, ace, "duplicate ACE inhibitor", true);
  pairs(arb, arb, "duplicate ARB", true);
  pairs(anticoag, pick(ANTIPLATELET), "anticoagulant + antiplatelet", false);
  pairs(anticoag, pick(NSAID), "anticoagulant + NSAID", false);
  const qt = pick(QT);
  pairs(qt, qt, "QT-prolonging combination", true);
  return out;
}

export function safetyPanel(docs: ChartDoc[], who: PatientIdentity, today: { chiefComplaint?: string; visitDate?: string; asOf?: string } = {}): SafetyPanel {
  const chart = usableChart(docs, who);
  const all = safetyExcerpts(chart.blocks, 365, chart.headers);
  const byId = new Map(docs.map((d) => [d.doc_id, d]));
  const read = (e: Excerpt): Fact[] => {
    const d = byId.get(e.doc_id)!;
    const page = d.pages.find((p) => p.page === e.page)!;
    const headings = new Set(d.sections.filter((s) => s.page === e.page && !s.name.startsWith("HEADER") && s.line_end > s.line_start).map((s) => s.line_start));
    return e.lines.filter((l) => !headings.has(l)).map((line) => ({ doc_id: e.doc_id, page: e.page, line, date: d.date, type: d.type, text: page.lines[line - 1]!.trim() }));
  };
  const tidy = (facts: Fact[]): Fact[] => [...new Map(facts.map((f) => [f.doc_id + "/" + f.page + "/" + f.line, f])).values()].sort((a, b) => b.date.localeCompare(a.date) || a.doc_id.localeCompare(b.doc_id) || a.page - b.page || a.line - b.line);
  const of = (kind: Excerpt["kind"]) => all.filter((e) => e.kind === kind);

  const code = tidy(of("code").flatMap(read)).filter((f) => codeKinds(f.text).length > 0);
  const asOf = today.asOf ?? new Date().toISOString().slice(0, 10);
  // from a longer note, keep the lines that state the reaction; if it only makes sense across lines, keep them all
  const allergies = tidy(of("allergy").flatMap((e) => { const f = read(e); const hit = f.filter((x) => REACTION.test(x.text) || PROSE_ALLERGY.test(x.text) || NONE.test(x.text)); return hit.length > 0 ? hit : f; }))
    .filter((f) => !FAMILY.test(f.text) && !RESOLVED.test(f.text) && !ALLERGY_NOISE.test(f.text));
  const activeAllergy = allergies.filter((f) => !NONE.test(f.text));

  const medExcerpts = of("medication");
  const [base, ...rest] = medExcerpts;
  const clean = (f: Fact): Fact => ({ ...f, text: cleanMedText(f.text) });
  const list = base ? read(base).filter((f) => DOSED.test(f.text)).map(clean) : [];
  const same = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]/g, "");
  const listed = new Set(list.map((f) => same(f.text)));
  const sectionOf = (f: Fact) => byId.get(f.doc_id)!.sections.find((s) => s.page === f.page && f.line >= s.line_start && f.line <= s.line_end)?.name ?? "";
  const discontinued = (f: Fact) => /DISCONT|STOPPED_MED/.test(sectionOf(f));
  const differ = tidy(rest.flatMap(read)).map(clean).filter((f) => (!listed.has(same(f.text)) || discontinued(f) || /\b(?:on hold|held|discontinued|stopped)\b/i.test(f.text)) && !/^asks\b/i.test(f.text));
  const instruction = (f: Fact) => HALT.test(f.text) || DOSE_CHANGE.test(f.text) || /\bon hold\b/i.test(f.text) || discontinued(f);
  const onLists = differ.filter((f) => DOSED.test(f.text) && !instruction(f) && !/^\d+\. |^(?:start|continue|increase|decrease|reduce|change)\b/i.test(f.text)).map((f) => medDrug(f.text));
  const instructed = differ.filter(instruction).map((f) => medDrug(f.text));
  const heldOnList = list.filter((f) => /\bon hold\b|\bheld\b/i.test(f.text));
  const candidates = [...new Set([...onLists, ...instructed])].filter((d) => d && !NOT_A_DRUG.test(d));
  const matches = (f: Fact, drug: string) => medDrug(f.text) === drug || (!drug.startsWith("insulin") && names(f.text, drug));
  const conflicts: DrugConflict[] = candidates.map((drug): DrugConflict => {
    const others = differ.filter((f) => matches(f, drug));
    return { drug, current: list.find((f) => matches(f, drug)) ?? null, others };
  }).filter((c) => c.others.length > 0)
    // basal + bolus insulin (for example glargine + lispro) is an intended pair, not a conflict
    .filter((c) => {
      if (!/insulin/i.test(c.drug + c.others.map((o) => o.text).join(" "))) return true;
      const partners = c.current ? [c.current.text] : list.map((f) => f.text);
      return !c.others.every((o) => partners.some((p) => basalBolus(p, o.text)));
    })
    .filter((c) => !c.others.every((o) => /sodium fluoride/i.test(o.text)));
  for (const f of heldOnList) {
    const drug = medDrug(f.text);
    if (!conflicts.some((c) => c.drug === drug)) conflicts.push({ drug, current: f, others: [] });
  }
  for (const c of classConflicts(list)) conflicts.push(c);

  const text = today.chiefComplaint?.trim() || (today.visitDate ? complaintFromVisit(chart.blocks, today.visitDate) : undefined);
  const groups = complaintGroups(text);
  const topics = topicsFor(text);
  const found = topicFacts(chart.blocks, topics);
  return {
    codeStatus: { facts: code, conflict: codeConflict(code, asOf) },
    allergies: { facts: allergies, conflict: allergies.some((f) => NONE.test(f.text)) && activeAllergy.length > 0 ? "One record says no known allergies, but others list an allergy or reaction." : null },
    medications: { list, conflicts },
    complaint: text && groups.length > 0 ? { text, groups: groups.map((g) => g.label), topics: topics.map((topic) => ({ topic, label: TOPIC_LABEL[topic], facts: found.filter((f) => f.topic === topic) })) } : null,
    identityWarning: hiddenPagesWarning({ ...chart, excerpts: [] }),
  };
}
