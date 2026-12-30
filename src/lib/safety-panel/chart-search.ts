// Chart search: picks the few record excerpts a question needs, so the model never sees a whole long chart.
// Pure functions, no network, no dependencies. Nothing here logs chart text.
//   1. checkIdentity   hides pages whose name, DOB or MRN is not this patient's, and says why
//   2. safetyExcerpts  always included: allergies and past reactions, code status, latest medications and disagreements
//   3. questionExcerpts best-matching sections, plus first/last/highest/lowest results for trend questions
// Every excerpt keeps its original page and line numbers, so citations still resolve to the source.

import { topicFacts, topicsFor } from "./complaint";

export interface Section { name: string; page: number; line_start: number; line_end: number }
export interface ChartDoc {
  doc_id: string;
  type: string;
  date: string; // ISO day
  pages: { page: number; lines: string[] }[];
  sections: Section[];
}
/** mrns: every MRN known for this patient (FHIR Patient.identifier), including outside facilities. */
export interface PatientIdentity { name: string; dob: string; mrns: string[] }
/** likelySamePatient: only one identifier differs and at least one other matches, so it may be an outside record or a scan error. */
export interface HiddenPage { doc_id: string; page: number; reasons: string[]; likelySamePatient: boolean }
export interface Excerpt { doc_id: string; page: number; lines: number[]; why: "safety" | "question" | "complaint"; kind?: SafetyKind }
export type SafetyKind = "allergy" | "code" | "medication";
export interface SearchResult { excerpts: Excerpt[]; hidden: HiddenPage[]; unidentified: { doc_id: string; page: number }[]; mrnChecked: boolean }
/** chiefComplaint: today's complaint. It adds the facts listed for its group in complaint.ts, and nothing when no group matches. */
export interface SearchOptions { maxChars?: number; recentDays?: number; chiefComplaint?: string }

// ---------- 1. identity ----------
const letters = (s: string) => s.toUpperCase().normalize("NFD").replace(/0/g, "O").replace(/1/g, "I").replace(/[^A-Z ,-]/g, "");
const SUFFIX = /[ ,]+(?:JR|SR|II|III|IV)\b/g;
/** "ROE, JANE M" and "Jane M. Roe" both become { first: "JANE", last: "ROE" }. */
export function splitName(raw: string): { first: string; last: string } {
  const s = letters(raw).replace(SUFFIX, "").trim();
  if (s.includes(",")) {
    const [last = "", rest = ""] = s.split(",");
    return { first: rest.trim().split(/ +/)[0] ?? "", last: last.trim().split(/ +/).at(-1) ?? "" };
  }
  const w = s.split(/ +/).filter(Boolean);
  return { first: w[0] ?? "", last: w.at(-1) ?? "" };
}
/** True when two words differ by at most one added, dropped or changed letter. */
function oneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}
const nearLast = (a: string, b: string) => a.split("-").some((x) => b.split("-").some((y) => x.length > 1 && x === y)) || oneOff(a, b);

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
/** ISO day. A two-digit year stays unknown as "??50", because it could be either century. */
export function isoDay(raw: string): string | null {
  const day = (y: string, m: number | string, d: string) => `${y.length === 2 ? `??${y}` : y}-${String(m).padStart(2, "0")}-${d.padStart(2, "0")}`;
  const iso = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(raw);
  if (iso) return day(iso[1]!, iso[2]!, iso[3]!);
  const us = /(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(raw);
  if (us) return day(us[3]!, us[1]!, us[2]!);
  const month = (w: string) => MONTHS.indexOf(w.slice(0, 3).toLowerCase()) + 1;
  const named = /([A-Za-z]{3,9})\.? +(\d{1,2}),? +(\d{4})/.exec(raw);
  if (named && month(named[1]!)) return day(named[3]!, month(named[1]!), named[2]!);
  const reversed = /(\d{1,2})[ -]([A-Za-z]{3,9})\.?,?[ -](\d{4})/.exec(raw);
  return reversed && month(reversed[2]!) ? day(reversed[3]!, month(reversed[2]!), reversed[1]!) : null;
}
const sameDay = (a: string, b: string) => (a.startsWith("??") || b.startsWith("??") ? a.slice(2) === b.slice(2) : a === b);
const id = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

const NOT_PATIENT = /(?:physician|provider|doctor|surgeon|nurse|author|attending|consultant|facility|hospital|clinic|pharmacy|practice|contact|guarantor|subscriber|insured|guardian|agent|proxy|mother|father|spouse|plan|user|staff|sender|recipient)(?:'s)?\s*$/i;
export function readIdentity(lines: string[]): { name?: string; dob?: string; mrn?: string } {
  const head = lines.slice(0, 10).join("\n");
  const value = "\\s*:\\s*([^\\n]+?)(?=\\s{2,}|\\s+(?:DOB|MRN|MR|Sex|Date of Birth)\\b|\\n|$)";
  const labelled = (label: string) => [...head.matchAll(new RegExp(`\\b${label}${value}`, "gi"))].find((m) => !NOT_PATIENT.test(head.slice(0, m.index).split("\n").at(-1) ?? ""))?.[1];
  const name = labelled("Patient(?:'s)?(?: Name)?") ?? labelled("Name");
  const dob = isoDay(/\b(?:DOB|D\.O\.B\.|Date of Birth|Birth ?date)\s*:?\s*([^\n]{0,24})/i.exec(head)?.[1] ?? "") ?? undefined;
  // Account numbers are left out on purpose: they change with every visit, so they would hide this patient's own pages.
  const mrn = /\b(?:MRN|MR ?(?:#|No\.?)|Med(?:ical|\.)? Rec(?:ord|\.)? ?(?:Number|No\.?|#)|Chart ?(?:#|No\.?))\s*[:#]?\s*((?=[A-Z-]*\d)[A-Z0-9-]+)/i.exec(head)?.[1];
  return { ...(name ? { name } : {}), ...(dob ? { dob } : {}), ...(mrn ? { mrn } : {}) };
}
export function checkIdentity(docs: ChartDoc[], who: PatientIdentity) {
  const me = splitName(who.name);
  const dob = isoDay(who.dob);
  const mrns = new Set(who.mrns.map(id));
  const hidden: HiddenPage[] = [];
  const unidentified: { doc_id: string; page: number }[] = [];
  for (const d of docs) {
    // undefined: the page carries no identifiers of its own
    const own = d.pages.map((p): HiddenPage | "ok" | undefined => {
      const got = readIdentity(p.lines);
      if (!got.name && !got.dob && !got.mrn) return undefined;
      const n = got.name ? splitName(got.name) : undefined;
      const dobSame = got.dob && dob ? sameDay(got.dob, dob) : undefined;
      const mrnSame = got.mrn && mrns.size > 0 ? mrns.has(id(got.mrn)) : undefined;
      const near = n ? nearLast(n.last, me.last) && oneOff(n.first, me.first) : false;
      const nameSame = n ? (n.first === me.first && n.last === me.last) || (near && dobSame === true && mrnSame === true) : undefined;
      const checks = [nameSame, dobSame, mrnSame];
      const reasons = ["name", "date of birth", "MRN"].filter((_, i) => checks[i] === false);
      if (reasons.length === 0) return "ok";
      const likelySamePatient = reasons.length === 1 && nameSame !== undefined && (nameSame ? checks.filter((c) => c === true).length >= 1 : dobSame === true && mrnSame === true);
      return { doc_id: d.doc_id, page: p.page, reasons, likelySamePatient };
    });
    d.pages.forEach((p, i) => {
      const before = own.slice(0, i).findLast((x) => x !== undefined);
      const after = own.slice(i + 1).find((x) => x !== undefined);
      // a fax often prints the patient only on its first page, so a page without identifiers follows its neighbor
      const verdict = own[i] ?? before ?? after;
      if (typeof verdict === "object") hidden.push({ ...verdict, page: p.page });
      else if (own[i] === undefined && (before === undefined || typeof after === "object")) unidentified.push({ doc_id: d.doc_id, page: p.page });
    });
  }
  return { hidden, unidentified, mrnChecked: mrns.size > 0 };
}

// ---------- text helpers ----------
export interface Block { doc: ChartDoc; section: Section; lines: string[]; tokens: string[] }
const STOP = new Set("a an and any are as at be been by can did do does ever for from give had has have her his how i if in is it its list me my need needs of on or patient please she he should since than that the their them then there they this to was were what when where which who why will with would you your chart record records document documented documents documentation date dates each every current currently latest recent most many much now told show type get got given remove removed any anything use used using ever bad result results test".split(" "));
function stem(w: string): string {
  if (/\d/.test(w)) return w;
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  const cut = /^(.{3,}?)(?:ed|ing)$/.exec(w)?.[1];
  if (cut && /[aeiouy]/.test(cut)) return /([bdgmnprt])\1$/.test(cut) ? cut.slice(0, -1) : cut; // stopped, stopping -> stop
  return w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w) ? w.slice(0, -1) : w;
}
// Short forms, brand names and their full names count as the same word.
const SAME = new Map(Object.entries({
  hgb: "hemoglobin", hb: "hemoglobin", "nt-probnp": "bnp", probnp: "bnp", hba1c: "a1c", scr: "creatinine", cr: "creatinine", plt: "platelet", asa: "aspirin", pcn: "penicillin", abx: "antibiotic", htn: "hypertension", afib: "fibrillation", cxr: "radiograph", ekg: "ecg", tte: "echocardiogram",
  eliquis: "apixaban", xarelto: "rivaroxaban", pradaxa: "dabigatran", savaysa: "edoxaban", coumadin: "warfarin", jantoven: "warfarin", lovenox: "enoxaparin", plavix: "clopidogrel", brilinta: "ticagrelor", effient: "prasugrel", lasix: "furosemide", demadex: "torsemide", bumex: "bumetanide", aldactone: "spironolactone",
  lantus: "glargine", basaglar: "glargine", toujeo: "glargine", humalog: "lispro", novolog: "aspart", glucophage: "metformin", jardiance: "empagliflozin", farxiga: "dapagliflozin", ozempic: "semaglutide", lipitor: "atorvastatin", crestor: "rosuvastatin", synthroid: "levothyroxine", keppra: "levetiracetam", lamictal: "lamotrigine", ancef: "cefazolin", kefzol: "cefazolin", rocephin: "ceftriaxone", bactrim: "sulfamethoxazole-trimethoprim", lopressor: "metoprolol", toprol: "metoprolol", cozaar: "losartan", protonix: "pantoprazole", spiriva: "tiotropium", tylenol: "acetaminophen", advil: "ibuprofen", motrin: "ibuprofen", aleve: "naproxen",
}));
const DRUGS = "apixaban rivaroxaban dabigatran edoxaban warfarin enoxaparin heparin clopidogrel ticagrelor prasugrel aspirin furosemide torsemide bumetanide spironolactone glargine metformin empagliflozin dapagliflozin semaglutide atorvastatin rosuvastatin levothyroxine levetiracetam lamotrigine cefazolin ceftriaxone penicillin amoxicillin vancomycin metoprolol losartan lisinopril amiodarone digoxin methotrexate prednisone naproxen ibuprofen".split(" ");
const canonical = new Map<string, string>();
/** The usual word for a short form, a brand name, or a drug name misread by one letter. */
function canon(w: string): string {
  const known = canonical.get(w);
  if (known !== undefined) return known;
  const c = SAME.get(w) ?? (w.length >= 7 && !DRUGS.includes(w) ? DRUGS.find((d) => d.length === w.length && oneOff(d, w)) : undefined) ?? w;
  if (canonical.size > 50000) canonical.clear();
  canonical.set(w, c);
  return c;
}
export const tokenize = (s: string) => (s.toLowerCase().match(/[a-z0-9]+(?:[.-][a-z0-9]+)*/g) ?? []).map((w) => stem(canon(w)));
const isAdmin = (type: string) => /fax cover|appointment letter/i.test(type);

// Clinical vocabulary. When a question touches a concept, the concept's other words are searched too.
const CONCEPTS: { ask: RegExp; terms: string }[] = [
  { ask: /allerg|reaction|anaphyl|intoleran|prophylaxis|antisep|skin prep|contrast|latex/i, terms: "allergy allergies reaction anaphylaxis hives rash itchy wheezing angioedema swelling" },
  { ask: /antibiotic|prophylaxis|infection/i, terms: "antibiotic cefazolin ceftriaxone cephalexin penicillin amoxicillin vancomycin clindamycin doxycycline azithromycin levofloxacin ciprofloxacin sulfamethoxazole" },
  { ask: /antisep|skin prep/i, terms: "chlorhexidine povidone-iodine betadine iodine antiseptic" },
  { ask: /intubat|airway|anesthe|laryngosc/i, terms: "intubated intubation airway laryngoscopy laryngoscope cormack-lehane mallampati anesthesia ventilation" },
  { ask: /transfus|blood product|blood type|crossmatch/i, terms: "transfusion antibody antibodies crossmatch red cells rh abo blood bank kell" },
  { ask: /blood thinner|anticoag|antiplatelet|doac/i, terms: "apixaban rivaroxaban dabigatran warfarin enoxaparin heparin clopidogrel ticagrelor aspirin anticoagulation" },
  { ask: /diuretic|water pill/i, terms: "furosemide torsemide bumetanide chlorthalidone hydrochlorothiazide spironolactone metolazone" },
  { ask: /ejection|lvef|\bef\b|echo/i, terms: "lvef ejection echocardiogram echo ventricular" },
  { ask: /kidney|renal|creatinine|egfr/i, terms: "creatinine egfr kidney" },
  { ask: /a1c|diabet/i, terms: "a1c glucose insulin" },
  { ask: /low (?:blood )?(?:glucose|sugar)|hypoglyc/i, terms: "glucose hypoglycemia low lows" },
  { ask: /tetanus|tdap/i, terms: "tdap td tetanus immunization" },
  { ask: /vaccin|immuniz/i, terms: "vaccine immunization influenza pneumococcal zoster tdap covid" },
  { ask: /cancer|malignan|tumou?r|biops/i, terms: "carcinoma adenocarcinoma melanoma malignant lymphoma biopsy pathology excision" },
  { ask: /code status|resuscit|\bdnr\b|polst/i, terms: "code status dnr dni polst molst resuscitation intubation" },
  { ask: /proxy|surrogate|power of attorney|decision.?maker|(?:can.?t|cannot|unable to) (?:decide|speak)|speak for|next of kin|emergency contact/i, terms: "proxy agent surrogate attorney alternate" },
  { ask: /\bfalls?\b|\bfell\b/i, terms: "fall fell tripped" },
  { ask: /smok|tobacco|cigar/i, terms: "smoker smoking tobacco pack-year cigarette" },
  { ask: /pressure (?:injury|ulcer|sore)|bed ?sore|wound/i, terms: "pressure injury ulcer wound sacral sacrum stage" },
  { ask: /incidental|imaging finding|nodule|\bmass\b/i, terms: "nodule mass cyst incidental repeat ct impression" },
  { ask: /oxygen|\bo2\b/i, terms: "oxygen nasal cannula spo2" },
  { ask: /cpap|sleep apnea/i, terms: "cpap titration h2o apnea" },
  { ask: /weight/i, terms: "weight kg target dry" },
  { ask: /missed|adheren|complian|skipp|taking (?:it|her|his)/i, terms: "late refill missed skipped adherence stretch cost ran out" },
  { ask: /hospital stay|hospitali|admission|admitted/i, terms: "discharge diagnosis hospital course" },
  { ask: /surger|replac|operat|arthroplast/i, terms: "arthroplasty operative procedure surgical" },
  { ask: /pacemaker|defibrillator|\bicd\b/i, terms: "pacemaker defibrillator battery device" },
  { ask: /aneurysm/i, terms: "aneurysm aortic" },
  { ask: /seizure|epilep/i, terms: "seizure levetiracetam lamotrigine valproate" },
  { ask: /bleed|hemorrhag/i, terms: "bleed bleeding melena ulcer hold held" },
  { ask: /gall ?bladder|gallstone/i, terms: "cholecystectomy cholelithiasis cholecystitis" },
  { ask: /appendix|appendic/i, terms: "appendectomy appendicitis" },
  { ask: /uterus|womb/i, terms: "hysterectomy uterine" },
  { ask: /breast/i, terms: "mammogram mastectomy lumpectomy bi-rads" },
  { ask: /colon|bowel/i, terms: "colonoscopy colectomy colon polyp" },
  { ask: /valve|murmur/i, terms: "valve regurgitation stenosis mitral aortic tricuspid" },
  { ask: /rhythm|arrhythm|palpitat|irregular heart|\bafib\b/i, terms: "rhythm monitor atrial fibrillation sinus ecg burden palpitations" },
  { ask: /heart failure|fluid overload/i, terms: "heart failure edema lvef bnp orthopnea diuresed" },
  { ask: /breathing test|lung function|spirometr|copd|emphysema/i, terms: "spirometry fev1 fvc predicted obstruction copd" },
  { ask: /lung|chest (?:x-?ray|ct|scan)/i, terms: "chest radiograph ct lobe pneumonia effusion" },
  { ask: /nsaid|ibuprofen|advil|motrin|aleve|naproxen/i, terms: "nsaid nsaids naproxen ibuprofen avoid" },
  { ask: /fractur|broke|broken|break/i, terms: "fracture radius hip cast splint tripped fall" },
  { ask: /numb|neuropath|feeling in/i, terms: "monofilament neuropathy numbness sensation" },
  { ask: /\bbones?\b|osteopor/i, terms: "osteopenia osteoporosis t-score density" },
  { ask: /memory|dementia|confus/i, terms: "dementia cognitive montreal delirium memory" },
  { ask: /mood|depress|anxi/i, terms: "depression anxiety phq-9 gad-7 mood" },
  { ask: /thyroid/i, terms: "thyroid tsh levothyroxine hypothyroidism" },
  { ask: /blood pressure|hypertens/i, terms: "bp hypertension losartan lisinopril" },
  { ask: /cholesterol|lipid|statin/i, terms: "ldl cholesterol atorvastatin rosuvastatin statin" },
  { ask: /anemi|blood count/i, terms: "hemoglobin anemia iron ferritin" },
  { ask: /eye|vision|sight/i, terms: "retinopathy cataract acuity glaucoma lens" },
  { ask: /hearing|deaf/i, terms: "hearing aids audiology loss" },
  { ask: /live|lives|living|home situation/i, terms: "lives living daughter son spouse alone" },
  { ask: /goal|wishes|prefer/i, terms: "goal prefers wishes care" },
  { ask: /equipment|walker|wheelchair|cane/i, terms: "walker wheelchair cane equipment" },
  { ask: /stent|\bcath|coronary|\bpci\b|heart attack/i, terms: "stent pci des coronary catheterization angioplasty lad rca infarction" },
  { ask: /blood clot|\bdvt\b|\bpe\b|embol|thrombo/i, terms: "dvt pe thrombosis embolism thrombus clot" },
  { ask: /h\.? ?pylori/i, terms: "pylori biopsy antrum" },
  { ask: /why|caus|reason/i, terms: "because due from likely" },
];
export function queryTerms(question: string): Map<string, number> {
  const q = new Map<string, number>();
  for (const t of tokenize(question)) if (!STOP.has(t) && t.length > 1) q.set(t, 1);
  for (const c of CONCEPTS) if (c.ask.test(question)) for (const t of tokenize(c.terms)) if (!q.has(t)) q.set(t, c.terms.startsWith("because") ? 0.2 : 0.9);
  return q;
}
function blocksOf(docs: ChartDoc[], hidden: HiddenPage[], headers = false): Block[] {
  const no = new Set(hidden.map((h) => `${h.doc_id}/${h.page}`));
  return docs.flatMap((doc) =>
    doc.sections.filter((s) => /^HEADER/.test(s.name) === headers && !no.has(`${doc.doc_id}/${s.page}`)).map((section) => {
      const lines = (doc.pages.find((p) => p.page === section.page)?.lines ?? []).slice(section.line_start - 1, section.line_end);
      return { doc, section, lines, tokens: tokenize(lines.join(" ")) };
    }),
  );
}
const range = (s: Section) => Array.from({ length: s.line_end - s.line_start + 1 }, (_, i) => s.line_start + i);
const whole = (b: Block, why: Excerpt["why"]): Excerpt => ({ doc_id: b.doc.doc_id, page: b.section.page, lines: range(b.section), why });
/** The section heading plus only the chosen lines (offsets into the block). */
const some = (b: Block, offsets: number[], why: Excerpt["why"]): Excerpt => ({
  doc_id: b.doc.doc_id, page: b.section.page, why,
  lines: [...new Set([0, ...offsets])].sort((x, y) => x - y).map((o) => b.section.line_start + o),
});
const newestFirst = (a: Block, b: Block) => b.doc.date.localeCompare(a.doc.date) || b.doc.doc_id.localeCompare(a.doc.doc_id);

/** Only the chosen lines. */
const only = (b: Block, offsets: number[]): Excerpt => ({ doc_id: b.doc.doc_id, page: b.section.page, why: "safety", lines: offsets.map((o) => b.section.line_start + o) });

// ---------- 2. always-included safety excerpts ----------
export const REACTION = /anaphyla|angioedema|adverse reaction|\ballergic (?:reaction|to)\b|\ballerg(?:y|ies)\s*(?::|to\b)|\b(?:latex|drug|contrast|iodine|penicillin|pcn|sulfa|food|nut|egg|shellfish|adhesive|tape) allerg|\b(?:throat|tongue|lip|facial|airway) (?:swelling|swelled|tightness)|\b(?:rash|hives|wheezing|itchy)\b.*\b(?:after|from|to|with)\b|\breaction to\b|\bintoleran/i;
/** "Sulfa: Stevens-Johnson syndrome", "Latex - contact dermatitis": an allergen followed by its reaction, outside any allergy heading. */
export const PROSE_ALLERGY = /^\s*(?:[-*]\s*)?(?:sulfa|sulfas|sulfonamides?|latex|penicillin|pcn|aspirin|asa|codeine|morphine|iodine|contrast|shellfish|peanuts?|nuts?|eggs?|nsaids?|ibuprofen)\s*(?::|[-–—])\s*(?:stevens|sjs|contact dermatitis|dermatitis|rash|hives|urticaria|anaphyla|angioedema|swelling|reaction|blister|wheez|bronchospasm)/i;
const FAMILY_OF = /\b(?:mother|father|brother|sister|sibling|family history|maternal|paternal|grandmother|grandfather)\b/i;
const NO_REACTION = /\b(?:no|denies|without|negative for)\b[^.;]{0,40}(?:reaction|rash|hives|wheez|allerg|anaphyla|swelling|intoleran)/i;
const CODES: [string, RegExp][] = [
  ["full", /(?<!\bnot )\bfull code\b|(?<!\bnot )\battempt (?:resuscitation|cpr)\b/i],
  ["dnr", /\b(?:dnr|dnar|do not (?:attempt )?resuscitat|allow natural death|no cpr|no code|no resuscitation|not for resuscitation)\b|do not (?:attempt )?resuscitat/i],
  ["dni", /\b(?:dni|do not intubate|no intubation)\b/i],
  ["limits", /\bnot\s+(?:a\s+)?full code\b|\b(?:comfort (?:measures|care)|comfort-focused|cmo|hospice|selective treatment|limited (?:treatment|interventions|code)|partial code|dnh|do not hospitali[sz]e)\b/i],
  ["revoked", /\b(?:dnr|dnar|dni|code status)\b[^\n]{0,30}\b(?:revoked|rescinded|reversed)\b|\brevoked\b[^\n]{0,20}\b(?:dnr|dnar|dni)\b/i],
];
const DIRECTIVE = /polst|molst|post form|advance directive|code status/i;
const MED_LIST = { test: (name: string) => name === "DISPENSED" || (/(?:^|_)(?:MEDS?|MEDICATIONS?)(?:_|$)/.test(name) && !/STOP|DISCONT|HELD|HOLD|GIVEN|ADMINIST|CHANGE|ALLERG|REVIEW/.test(name)) };
export const DOSED = /\b\d[\d.,]*(?:-\d+)? ?(?:mg|mcg|units?|g|meq|puffs?|ml)\b/i;
const normMed = (l: string) => l.toLowerCase().replace(/^[-*\d.) ]+/, "").replace(/,? ?\d+-day supply/, "").replace(/\s+/g, " ").trim();
export const drugOf = (l: string) => canon(normMed(l).split(/[ ,]/)[0] ?? "");
const ORDER = /\b(?:stop|start|increase|decrease|reduce|continue|hold|held|change|restart|resume|discontinue|do not|on hold)/i;
export const DOSE_CHANGE = /^(?=.*\b\d[\d.,]*(?:-\d+)? ?(?:mg|mcg|units?|g|meq|puffs?|ml)\b)(?=.*\b(?:increase|increased|decrease|decreased|reduce|reduced|change[d]? to|dose (?:change|increase|reduction))\b)/i;
export const DISCONTINUED = /DISCONT|STOPPED_MED/i;
export const HALT = /\b(?:stop|stopped|hold|held|discontinued?|on hold|do not (?:take|restart|resume)|restart|resume|cleared to)/i;
// Drugs where a missed stop, hold or restart does the most harm.
export const HIGH_RISK = "apixaban rivaroxaban dabigatran edoxaban warfarin enoxaparin heparin clopidogrel ticagrelor prasugrel insulin digoxin methotrexate".split(" ");
const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** headers: page headers, where some forms print allergies and code status. */
export function safetyExcerpts(blocks: Block[], recentDays: number, headers: Block[] = []): Excerpt[] {
  const out: Excerpt[] = [];
  const label = (kind: SafetyKind) => { for (const e of out) e.kind ??= kind; };
  const every = [...blocks, ...headers].sort(newestFirst);
  const isHeader = new Set(headers);
  const sorted = blocks.filter((b) => !isAdmin(b.doc.type)).sort(newestFirst);
  const newest = sorted[0]?.doc.date ?? every[0]?.doc.date;
  if (!newest) return out;
  // allergies: the newest copy of every differently worded allergy statement
  const seen = new Set<string>();
  const isAllergy = (b: Block) => /ALLERG|ADVERSE_REACTION/.test(b.section.name);
  for (const b of every) {
    if (!isAllergy(b)) continue;
    const key = squash(b.lines.slice(1).join(" "));
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(whole(b, "safety"));
  }
  // allergies and reactions written anywhere else, which often never reach the allergy list
  for (const b of every) {
    if (isAllergy(b)) continue;
    const from = isHeader.has(b) ? 0 : 1;
    const body = b.lines.slice(from).join("\n");
    const hits = [...body.matchAll(/[^.;]+(?:[.;](?!\d)|$)/g)].filter((m) => { const t = m[0].replace(/\n/g, " "); return (REACTION.test(t) || PROSE_ALLERGY.test(t)) && !NO_REACTION.test(t) && !/rhinitis|seasonal|hay fever/i.test(t) && !FAMILY_OF.test(t); });
    const key = squash(hits.map((m) => m[0]).join(" "));
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (!isHeader.has(b) && b.lines.length <= 7) { out.push(whole(b, "safety")); continue; }
    const lineAt = (at: number) => from + body.slice(0, at).split("\n").length - 1;
    const rows = new Set(hits.flatMap((m) => { const start = m.index + (/^\s*/.exec(m[0])?.[0].length ?? 0); const a = lineAt(start), z = lineAt(m.index + m[0].trimEnd().length); return Array.from({ length: z - a + 1 }, (_, i) => a + i); }));
    out.push(isHeader.has(b) ? only(b, [...rows]) : some(b, [...rows], "safety"));
  }
  label("allergy");
  // code status: the newest record of each kind, with every treatment limit written in that same record
  const codes = new Set<string>();
  const codeDocs = new Set<ChartDoc>();
  // A revocation ("DNR revoked") is its own kind, so the earlier DNR it revokes is still kept.
  const kindsOf = (l: string) => { const ks = CODES.filter(([, rx]) => rx.test(l)).map(([k]) => k); return ks.includes("revoked") ? ks.filter((k) => k !== "dnr" && k !== "dni") : ks; };
  for (const b of every) {
    const fresh = [...new Set(b.lines.flatMap(kindsOf))].filter((k) => !codes.has(k));
    if (fresh.length === 0 || isAdmin(b.doc.type)) continue;
    fresh.forEach((k) => codes.add(k));
    codeDocs.add(b.doc);
  }
  for (const b of every) {
    if (!codeDocs.has(b.doc)) continue;
    const rows = b.lines.flatMap((l, i) => (kindsOf(l).length > 0 ? [i] : []));
    if (isHeader.has(b)) { if (rows.length > 0) out.push(only(b, rows)); }
    else if (rows.length > 0 || (DIRECTIVE.test(b.doc.type) && /INTERVENTION|TREATMENT|RESUSC|INTUBAT|ORDER|NUTRITION/.test(b.section.name))) out.push(b.lines.length <= 7 ? whole(b, "safety") : some(b, rows, "safety"));
  }
  label("code");
  // medications: the newest list in full, then only the lines of other recent lists that disagree with it
  const doses = (b: Block) => b.lines.filter((l) => DOSED.test(l)).length;
  const lists = sorted.filter((b) => MED_LIST.test(b.section.name) && doses(b) > 0);
  const recent = lists.filter((b) => daysBetween(b.doc.date, newest) <= recentDays);
  // The newest reconciled list is the base, even when an older list is longer.
  const base = recent[0] ?? lists[0];
  if (base) {
    out.push(whole(base, "safety"));
    const agreed = new Set(base.lines.slice(1).map(normMed));
    const reported = new Set<string>();
    const disputed = new Set<string>();
    for (const b of recent) {
      if (b === base) continue;
      const odd = b.lines.flatMap((l, i) => (i > 0 && DOSED.test(l) && !agreed.has(normMed(l)) && !reported.has(normMed(l)) ? [i] : []));
      if (odd.length === 0) continue;
      odd.forEach((i) => { reported.add(normMed(b.lines[i]!)); disputed.add(drugOf(b.lines[i]!)); });
      out.push(some(b, odd, "safety"));
    }
    // for each disputed drug, the newest written instruction about it
    for (const drug of disputed) {
      const orders = sorted.filter((b) => !MED_LIST.test(b.section.name) && b.lines.some((l) => names(l, drug) && ORDER.test(l)));
      const dosed = orders.find((b) => b.lines.some((l) => names(l, drug) && ORDER.test(l) && DOSED.test(l)));
      for (const b of new Set([orders[0], dosed])) if (b) out.push(whole(b, "safety"));
    }
  }
  // the newest stop, hold or restart of each high-risk drug, even when the lists agree
  // the newest stop, hold, restart or dose change of each drug, even when the lists agree (any drug, not only high-risk)
  const haltDrugs = [...new Set([...HIGH_RISK, ...sorted.flatMap((b) => b.lines.flatMap((l, i) => ((HALT.test(l) || DOSE_CHANGE.test(l) || (i > 0 && (HALT.test(b.section.name) || DISCONTINUED.test(b.section.name)))) && !MED_LIST.test(b.section.name) ? [drugOf(l)] : [])))])].filter((d) => /^[a-z][a-z-]{3,}$/.test(d));
  for (const drug of haltDrugs) {
    for (const b of sorted) {
      const rows = b.lines.flatMap((l, i) => (names(l, drug) && (HALT.test(l) || DOSE_CHANGE.test(l) || (i > 0 && (HALT.test(b.section.name) || DISCONTINUED.test(b.section.name)))) ? [i] : []));
      if (rows.length === 0) continue;
      out.push(some(b, rows, "safety"));
      break;
    }
  }
  label("medication");
  return out;
}
export const names = (line: string, drug: string) => line.toLowerCase().includes(drug) || (line.toLowerCase().match(/[a-z]{6,}/g) ?? []).some((w) => canon(w) === drug);

// ---------- 3. question excerpts ----------
const SERIES = /\b(?:trend|over time|changed?|highest|lowest|peak|maximum|minimum|first|earliest|fall|rise|rose|below|above|most recent|latest|last)\b/i;
export function questionExcerpts(blocks: Block[], question: string): Excerpt[] {
  const q = queryTerms(question);
  const pool = blocks.filter((b) => !isAdmin(b.doc.type));
  const df = new Map<string, number>();
  for (const b of pool) for (const t of new Set(b.tokens)) df.set(t, (df.get(t) ?? 0) + 1);
  const avg = pool.reduce((n, b) => n + b.tokens.length, 0) / Math.max(1, pool.length);
  const dates = [...new Set(pool.map((b) => b.doc.date))].sort();
  const wantsNew = /\b(?:current|currently|latest|most recent|last|now)\b/i.test(question);
  const scored = pool.map((b) => {
    const tf = new Map<string, number>();
    for (const t of b.tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    const title = new Set(tokenize(`${b.doc.type} ${b.section.name.replace(/_/g, " ")}`));
    let score = 0;
    for (const [t, w] of q) {
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (pool.length - n + 0.5) / (n + 0.5));
      const f = tf.get(t) ?? 0;
      if (f > 0) score += w * idf * ((f * 2.2) / (f + 1.2 * (0.25 + (0.75 * b.tokens.length) / avg)));
      if (title.has(t)) score += w * idf * 0.5;
    }
    if (wantsNew) score *= 0.6 + (0.4 * (dates.indexOf(b.doc.date) + 1)) / dates.length;
    return { b, score };
  }).filter((x) => x.score > 0).sort((x, y) => y.score - x.score || newestFirst(x.b, y.b));

  const out: Excerpt[] = [];
  // measured values: send the first, last, highest and lowest result, and the first past any limit in the question
  if (SERIES.test(question)) {
    const limit = /(?:below|under|above|over)\s+(\d+(?:\.\d+)?)/i.exec(question);
    for (const t of q.keys()) {
      if (!/^[a-z][a-z0-9]{2,}$/.test(t)) continue;
      const rx = new RegExp(`\\b${t}\\b[^\\d\\n]{0,22}?(?:\\([^)]*\\)\\s*)?(\\d+(?:\\.\\d+)?)\\s*(?:%|m|g|k|u|$)`, "i");
      const pts = pool.filter((b) => /report|echo/i.test(b.doc.type)).flatMap((b) => {
        const i = b.lines.findIndex((l, n) => n > 0 && rx.test(l));
        return i < 0 ? [] : [{ b, i, v: Number(rx.exec(b.lines[i]!)![1]) }];
      }).sort((x, y) => newestFirst(y.b, x.b));
      if (pts.length < 2) continue;
      const one = [...new Map(pts.map((p) => [p.b.doc.doc_id, p])).values()];
      const pick = new Set(one.length <= 6 ? one : [one[0]!, one.at(-1)!, one.reduce((m, p) => (p.v > m.v ? p : m)), one.reduce((m, p) => (p.v < m.v ? p : m))]);
      if (limit) {
        const cut = Number(limit[1]);
        const hit = one.find((p) => (/below|under/i.test(limit[0]) ? p.v < cut : p.v > cut));
        if (hit) pick.add(hit);
      }
      for (const p of pick) out.push(some(p.b, [p.i], "question"));
    }
  }
  const top = scored[0]?.score ?? 0;
  // the best-matching record is usually short, and its other sections often finish the answer
  const best = new Set(scored.slice(0, 2).map((x) => x.b.doc));
  for (const b of pool) if (best.has(b.doc) && !/^VITAL|^PROBLEM|^MEDICATIONS?$/.test(b.section.name)) out.push(whole(b, "question"));
  const perDoc = new Map<string, number>();
  for (const { b, score } of scored) {
    if (score < top * 0.3 || out.length >= 32) break;
    const n = perDoc.get(b.doc.doc_id) ?? 0;
    if (n >= 2) continue;
    perDoc.set(b.doc.doc_id, n + 1);
    out.push(whole(b, "question"));
  }
  return out;
}

// ---------- put together ----------
/** Every usable part of the chart after the identity check. */
export function usableChart(docs: ChartDoc[], who: PatientIdentity) {
  const id = checkIdentity(docs, who);
  return { ...id, blocks: blocksOf(docs, id.hidden), headers: blocksOf(docs, id.hidden, true) };
}
export function searchChart(docs: ChartDoc[], who: PatientIdentity, question: string, opts: SearchOptions = {}): SearchResult {
  const { hidden, unidentified, mrnChecked, blocks, headers } = usableChart(docs, who);
  const text = new Map(docs.map((d) => [d.doc_id, d]));
  const size = (e: Excerpt) => 230 + e.lines.reduce((n, l) => n + (text.get(e.doc_id)!.pages.find((p) => p.page === e.page)!.lines[l - 1]?.length ?? 0) + 14, 0);
  const max = opts.maxChars ?? 10000;
  const chosen = new Map<string, Excerpt>();
  let used = 0;
  const add = (e: Excerpt, cap: number): boolean => {
    const key = `${e.doc_id}/${e.page}`;
    const old = chosen.get(key);
    const merged = old ? { ...old, lines: [...new Set([...old.lines, ...e.lines])].sort((a, b) => a - b) } : e;
    const cost = size(merged) - (old ? size(old) : 0);
    if (used + cost > cap) return false;
    used += cost;
    chosen.set(key, merged);
    return true;
  };
  // Safety first, and never dropped for space. The question's matches then fill what is left, with a guaranteed share.
  for (const e of safetyExcerpts(blocks, opts.recentDays ?? 365, headers)) add(e, Number.POSITIVE_INFINITY);
  for (const f of topicFacts(blocks, topicsFor(opts.chiefComplaint, question))) add({ doc_id: f.doc_id, page: f.page, lines: [f.line], why: "complaint" }, Number.POSITIVE_INFINITY);
  const cap = Math.max(max, used + max / 2);
  for (const e of questionExcerpts(blocks, question)) add(e, cap);
  const order = new Map(docs.map((d, i) => [d.doc_id, i]));
  return { excerpts: [...chosen.values()].sort((a, b) => order.get(a.doc_id)! - order.get(b.doc_id)! || a.page - b.page), hidden, unidentified, mrnChecked };
}
