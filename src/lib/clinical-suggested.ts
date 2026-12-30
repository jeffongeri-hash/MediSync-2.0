// Suggested clinical questions for the MediSync Clinical AI sidebar, answered deterministically
// from the patient's own chart items (FHIR + OCR) with citations. Synthetic data only.
// Answers use provider-first formatting: a bold clinical headline + short date, crisp finding lines,
// and compact rows with short citation pills (TTE, Lab, Cath, Med, ...). The patient's name is never repeated.
import type { CitedBullet } from "./clinical-ai";
import type { ClinicalSourceItem, PatientClinicalContext } from "./clinical-chart";

export type SuggestedQuestionId =
  | "troponin"
  | "ntprobnp"
  | "echo"
  | "blood_thinners"
  | "cath_surgeries"
  | "allergies"
  | "meds"
  | "last_cath"
  | "recent_med_changes"
  | "recent_procedures";

export type ProviderCitation = { itemId: string; label: string };

export type ProviderBadge =
  | "Started"
  | "Increased"
  | "Decreased"
  | "Intensified"
  | "Reduced"
  | "Adjusted"
  | "Changed"
  | "Continued"
  | "Stopped"
  | "Updated";

export type ProviderRow = {
  badge?: ProviderBadge;
  title: string;
  date?: string;
  detail?: string;
  citations: ProviderCitation[];
};

/** Structured, scannable layout rendered by the sidebar; `answer`/`bullets` stay as plain-text equivalents. */
export type ProviderAnswerView = {
  headline: string;
  flag?: "HIGH" | "LOW";
  date?: string;
  qualifier?: string;
  tone?: "default" | "alert" | "positive" | "muted";
  lines?: string[];
  rows?: ProviderRow[];
  citations: ProviderCitation[];
};

export type SuggestedAnswer = {
  answer: string;
  bullets: CitedBullet[];
  citations: { itemId: string; label: string }[];
  view?: ProviderAnswerView;
};

const BLOOD_THINNERS =
  /\b(apixaban|eliquis|rivaroxaban|xarelto|dabigatran|pradaxa|edoxaban|savaysa|warfarin|coumadin|jantoven|enoxaparin|lovenox|heparin|fondaparinux|clopidogrel|plavix|ticagrelor|brilinta|prasugrel|effient|aspirin|dipyridamole)\b/i;

export const CHART_AS_OF = "2026-12-23";
export const SIX_MONTHS_AGO = "2026-06-23";

export function detectSuggestedQuestion(question: string): SuggestedQuestionId | null {
  const q = question.toLowerCase();
  if (/(recent|medication|med)\s*(med(ication)?s?\s*)?(change|changed|changes)|med(ication)? changes|changes? (to|in) (the )?(meds|medications)/.test(q)) return "recent_med_changes";
  if (/(last|recent|past)\s*(6|six)\s*months|procedures? .*months|surgeries .*months/.test(q)) return "recent_procedures";
  if (/troponin/.test(q)) return "troponin";
  if (/(nt-?\s?pro|bnp|natriuretic)/.test(q)) return "ntprobnp";
  if (/(echo|echocardiogra|lvef|ejection fraction|\bef\b)/.test(q)) return "echo";
  if (/(blood thinner|anticoagul|antiplatelet)/.test(q)) return "blood_thinners";
  if (/\bcath\b|catheteri[sz]ation|angiogra/.test(q) && !/surger/.test(q)) return "last_cath";
  if (/(\bcath\b|catheteri[sz]ation|surger|surgical|operation|pci|stent)/.test(q)) return "cath_surgeries";
  if (/allerg/.test(q)) return "allergies";
  if (/(medication list|current medications|active medications|med list|list .*meds)/.test(q))
    return "meds";
  return null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function numOf(v?: string): number | null {
  const m = /(-?\d+(?:\.\d+)?)/.exec(v ?? "");
  return m ? Number(m[1]) : null;
}
function unitOf(v?: string): string {
  const m = /-?\d+(?:\.\d+)?\s*([a-zA-Z/%µ]+)/.exec(v ?? "");
  return m ? ` ${m[1]}` : "";
}
function round1(n: number) {
  return Math.round(n * 10) / 10;
}
function fmtDate(d?: string) {
  return d ? d.slice(0, 10) : "";
}
function fmtNum(n: number) {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
/** "Nov 12, 2026" */
export function longDate(d?: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? "");
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : "";
}
/** "Nov 12" (adds the year when it isn't the chart year) */
export function shortDate(d?: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? "");
  if (!m) return "";
  const base = `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`;
  return m[1] === CHART_AS_OF.slice(0, 4) ? base : `${base}, ${m[1]}`;
}

function allItems(ctx: PatientClinicalContext): ClinicalSourceItem[] {
  return [...(ctx.items ?? []), ...(ctx.ocrDocument?.extractedItems ?? [])];
}

/** Short, never-truncated citation pill label. */
export function shortCiteLabel(i: ClinicalSourceItem): string {
  if (i.provenance.kind === "ocr" || i.source === "ocr") return "Note";
  const t = `${i.title} ${i.valueText ?? ""}`;
  if (/(echocardiogra|\btte\b|\btee\b|\becho\b)/i.test(i.title)) return "TTE";
  if (/(catheteri[sz]ation|coronary angio|\bpci\b)/i.test(i.title) && !/urinary|foley/i.test(t)) return "Cath";
  if (i.category === "lab") return "Lab";
  if (i.category === "medication") return "Med";
  if (i.category === "allergy") return "Allergy";
  if (i.category === "problem") return "Problem";
  if (i.category === "document") return i.provenance.kind === "fhir" && i.provenance.resourceType === "Procedure" ? "Proc" : "Report";
  return "FHIR";
}

const cite = (i: ClinicalSourceItem): ProviderCitation => ({ itemId: i.id, label: shortCiteLabel(i) });

function dedupeByLabel(cites: ProviderCitation[]) {
  const seen = new Set<string>();
  return dedupe(cites).filter((c) => (seen.has(c.label) ? false : (seen.add(c.label), true)));
}

function dedupe(cites: ProviderCitation[]) {
  const seen = new Set<string>();
  return cites.filter((c) => (seen.has(c.itemId) ? false : (seen.add(c.itemId), true)));
}

const byDateDesc = (a: ClinicalSourceItem, b: ClinicalSourceItem) =>
  (b.date ?? "").localeCompare(a.date ?? "");

function checkedCitations(items: ClinicalSourceItem[], prefer: ClinicalSourceItem["category"][]) {
  const out: ClinicalSourceItem[] = [];
  for (const c of prefer) out.push(...items.filter((i) => i.category === c).sort(byDateDesc).slice(0, 2));
  if (out.length === 0) out.push(...items.slice(0, 2));
  return out;
}

const SECTION_NAMES: Record<ClinicalSourceItem["category"], string> = {
  lab: "Labs",
  document: "Reports & procedures",
  medication: "Meds",
  problem: "Problems",
  allergy: "Allergies",
};

function plainOf(view: ProviderAnswerView): string {
  const head = [view.headline + (view.flag ? ` [${view.flag}]` : ""), view.date].filter(Boolean).join(" · ");
  return `${head}${view.qualifier ? ` (${view.qualifier})` : ""}`;
}

function build(view: ProviderAnswerView, rowBullets?: CitedBullet[]): SuggestedAnswer {
  const citations = dedupe([...view.citations, ...(view.rows ?? []).flatMap((r) => r.citations)]);
  view = { ...view, citations: dedupeByLabel(view.citations) };
  const bullets: CitedBullet[] =
    rowBullets ??
    [
      ...(view.lines ?? []).map((text) => ({ text, citations: [] as ProviderCitation[] })),
      ...(view.rows ?? []).map((r) => ({
        text: [r.badge, r.title, r.date, r.detail].filter(Boolean).join(" · "),
        citations: r.citations,
      })),
    ];
  return { answer: plainOf(view), bullets, citations, view: { ...view, citations: dedupe(view.citations) } };
}

function notDocumented(
  items: ClinicalSourceItem[],
  what: string,
  prefer: ClinicalSourceItem["category"][],
): SuggestedAnswer {
  const checked = checkedCitations(items, prefer);
  const sections = prefer.map((c) => SECTION_NAMES[c]).join(" & ");
  return build({
    headline: `No ${what} documented`,
    qualifier: `checked ${sections}`,
    tone: "muted",
    citations: dedupe(checked.map(cite)),
  });
}

function cleanDrug(m: ClinicalSourceItem) {
  return m.title
    .replace(/\s+(oral|injectable)?\s*(tablet|capsule|solution|injection)s?\b.*$/i, "")
    .replace(/\s+oral\b.*$/i, "")
    .trim();
}
function freqOf(m: ClinicalSourceItem) {
  const v = m.valueText ?? "";
  if (/\bBID\b|twice daily/i.test(v)) return " BID";
  if (/\bTID\b|three times daily/i.test(v)) return " TID";
  if (/\bQID\b|four times daily/i.test(v)) return " QID";
  return "";
}
const drugWithFreq = (m: ClinicalSourceItem) => `${cleanDrug(m)}${freqOf(m)}`;

function sentences(t: string) {
  return t
    .split(/(?<=\.)\s+|;\s*/)
    .map((s) => s.replace(/\.\s*$/, "").trim())
    .filter(Boolean);
}

const VESSEL_POS: Record<string, string> = { proximal: "prox", mid: "mid", distal: "dist" };

function cathHeadline(report: ClinicalSourceItem, sameDay: ClinicalSourceItem[]) {
  const t = report.valueText ?? "";
  const st = /(\d{1,3})%\s*(proximal|mid|distal)?\s*([A-Z]{2,4})\b/.exec(t);
  const treated = /\b(DES|drug-eluting stent|stent)\b/i.test(t) || sameDay.some((h) => /\bpci\b|stent/i.test(h.title));
  if (!st) return cleanTitle(report.title);
  const pos = st[2] ? ` ${VESSEL_POS[st[2].toLowerCase()] ?? st[2]}` : "";
  return `${st[1]}%${pos} ${st[3]}${treated ? " → DES" : ""}`;
}
function cathSummary(report: ClinicalSourceItem) {
  const parts = sentences(report.valueText ?? "");
  return parts
    .slice(1)
    .map((s) => s.replace(/\bmid-LAD\b/, "mid LAD").replace(/\bproximal\b/i, "prox"))
    .join(" · ");
}
function cleanTitle(t: string) {
  return t.replace(/\s*\((procedure|regime\/therapy)\)\s*$/i, "").trim();
}

function procShortName(i: ClinicalSourceItem) {
  const t = i.title;
  if (/(echocardiogra|transthoracic|\btte\b)/i.test(t)) return "TTE";
  if (/transesophageal|\btee\b/i.test(t)) return "TEE";
  if (/\bpci\b|stent/i.test(t)) return "PCI";
  if (/catheteri[sz]ation|coronary angio/i.test(t)) return "Coronary cath";
  if (/stress/i.test(t)) return "Stress ECG";
  if (/cholecystectomy/i.test(t)) return "Lap cholecystectomy";
  return cleanTitle(t);
}

function procTakeaway(i: ClinicalSourceItem, cathReport?: ClinicalSourceItem) {
  const v = (i.valueText ?? "").trim();
  if (/(echocardiogra|transthoracic|\btte\b)/i.test(i.title)) {
    const ef = /(?:LVEF|EF|ejection fraction)\s*(?:of\s*)?(?:is\s*)?(\d{1,2})\s*%/i.exec(v);
    const rest = sentences(v.replace(/^(?:LVEF|EF|ejection fraction)\s*(?:of\s*)?(?:is\s*)?\d{1,2}\s*%\s*(?:\([^)]*\))?\s*[.;,]?\s*/i, ""));
    return [ef ? `LVEF ${ef[1]}%` : "", rest[0] ? rest[0].charAt(0).toLowerCase() + rest[0].slice(1) : ""].filter(Boolean).join(", ");
  }
  if (/catheteri[sz]ation|coronary angio/i.test(i.title)) {
    return cathHeadline(i, []).replace(" → ", " ");
  }
  if (/\bpci\b|stent/i.test(i.title)) {
    const src = `${i.title} ${v} ${cathReport?.valueText ?? ""}`;
    const st = /(\d{1,3})%\s*(proximal|mid|distal)?\s*([A-Z]{2,4})\b/.exec(src);
    const des = /\bDES\b|drug-eluting/i.test(src) ? "DES" : "stent";
    if (st) return `${des} to ${st[1]}%${st[2] ? ` ${VESSEL_POS[st[2].toLowerCase()]}` : ""} ${st[3]}`;
    return sentences(v)[0] ?? "";
  }
  if (/stress/i.test(i.title)) {
    const pos = /\bpositive\b/i.test(v);
    const st = /(\d+(?:\.\d+)?)\s*mm ST depression(?:\s+in\s+(\w+)\s+leads)?/i.exec(v);
    if (pos) return [`Positive${/ischemia/i.test(v) ? " for ischemia" : ""}`, st ? `${st[1]} mm${st[2] ? ` ${st[2]}` : ""} ST depression` : ""].filter(Boolean).join(", ");
  }
  return sentences(v)[0] ?? "";
}

function changeOf(m: ClinicalSourceItem): ProviderBadge {
  const note = m.valueText ?? "";
  const explicit = /\b(started|stopped|discontinued|increased|decreased|intensified|reduced|changed|adjusted|continued)\b/i.exec(note);
  if (explicit) {
    const w = explicit[1]!.toLowerCase();
    if (w === "discontinued") return "Stopped";
    return (w.charAt(0).toUpperCase() + w.slice(1)) as ProviderBadge;
  }
  if (/(stopped|completed|cancelled)/i.test(m.status ?? "")) return "Stopped";
  return "Updated";
}

export function answerSuggestedChartQuestion(
  id: SuggestedQuestionId,
  ctx: PatientClinicalContext,
): SuggestedAnswer {
  const items = allItems(ctx);
  const text = (i: ClinicalSourceItem) => `${i.title} ${i.valueText ?? ""} ${i.drugName ?? ""}`;

  if (id === "troponin" || id === "ntprobnp") {
    const re = id === "troponin" ? /troponin/i : /(nt-?\s?pro\s?bnp|bnp|natriuretic)/i;
    const label = id === "troponin" ? "troponin" : "NT-proBNP";
    const hits = items.filter((i) => re.test(text(i))).sort(byDateDesc);
    if (hits.length === 0) return notDocumented(items, `${label} result`, ["lab", "document"]);
    const last = hits[0]!;
    const prev = hits.find((h) => h !== last && numOf(h.valueText) !== null);
    const lv = numOf(last.valueText);
    const pv = prev ? numOf(prev.valueText) : null;
    const unit = unitOf(last.valueText);
    const flag = /\(HIGH\)/.test(last.valueText ?? "") ? "HIGH" : /\(LOW\)/.test(last.valueText ?? "") ? "LOW" : undefined;
    const lines: string[] = [];
    if (lv !== null && pv !== null && prev) {
      const d = round1(lv - pv);
      const arrow = d > 0 ? "↑ " : d < 0 ? "↓ " : "";
      const when = fmtDate(prev.date) === fmtDate(last.date) ? "same day" : longDate(prev.date);
      lines.push(`${arrow}${d >= 0 ? "+" : "−"}${fmtNum(Math.abs(d))}${unit} from prior ${fmtNum(pv)}${unitOf(prev.valueText) || unit} (${when})`);
    }
    const cites = dedupe([last, ...(prev ? [prev] : [])].map(cite));
    return build({
      headline: lv !== null ? `${fmtNum(lv)}${unit}` : (last.valueText ?? last.title),
      flag,
      date: longDate(last.date),
      qualifier: flag === "HIGH" && id === "troponin" ? "elevated" : undefined,
      tone: flag === "HIGH" ? "alert" : "default",
      lines,
      citations: cites,
    });
  }

  if (id === "echo") {
    const hits = items
      .filter((i) => /(echocardiogra|\becho\b|transthoracic|transesophageal|\btte\b|\btee\b)/i.test(text(i)))
      .sort(byDateDesc);
    if (hits.length === 0) return notDocumented(items, "echocardiogram", ["document", "lab"]);
    const last = hits[0]!;
    const raw = (last.valueText ?? "").trim();
    const ef = /(?:LVEF|EF|ejection fraction)\s*(?:of\s*)?(?:is\s*)?(\d{1,2})\s*%\s*(?:\(([^)]*)\))?/i.exec(raw);
    const findings = sentences(raw.replace(/^(?:LVEF|EF|ejection fraction)\s*(?:of\s*)?(?:is\s*)?\d{1,2}\s*%\s*(?:\([^)]*\))?\s*[.;,]?\s*/i, ""));
    const lines = ef ? (findings.length ? [findings.join(" · ")] : []) : sentences(raw).length ? [sentences(raw).join(" · ")] : [];
    return build({
      headline: ef ? `LVEF ${ef[1]}%` : "EF not stated",
      date: longDate(last.date),
      qualifier: ef?.[2]?.trim(),
      lines,
      citations: [cite(last)],
    });
  }

  if (id === "blood_thinners") {
    const meds = [
      ...items.filter((i) => i.category === "medication"),
      ...(ctx.destinationItems ?? []),
    ];
    const hits = meds.filter((m) => BLOOD_THINNERS.test(text(m)));
    const active = hits.filter((m) => !/(stopped|completed|cancelled|entered-in-error)/i.test(m.status ?? ""));
    if (active.length > 0) {
      const rows: ProviderRow[] = active.map((m) => ({ title: drugWithFreq(m), date: shortDate(m.date) || undefined, citations: [cite(m)] }));
      return build({
        headline: `Yes — ${active.length} antithrombotic${active.length === 1 ? "" : "s"}`,
        tone: "positive",
        rows,
        citations: [],
      });
    }
    const inactive = hits.slice(0, 2);
    return build({
      headline: "No active blood thinners",
      qualifier: `checked ${meds.length} med${meds.length === 1 ? "" : "s"}`,
      tone: "muted",
      rows: inactive.map((m) => ({ badge: "Stopped" as ProviderBadge, title: cleanDrug(m), date: shortDate(m.date) || undefined, citations: [cite(m)] })),
      citations: dedupe(meds.slice(0, 3).map(cite)),
    });
  }

  if (id === "cath_surgeries") {
    const procs = items.filter((i) => i.category === "document");
    const cath = procs
      .filter((i) => /(catheteri[sz]ation|coronary angio|\bpci\b|stent)/i.test(text(i)))
      .sort(byDateDesc);
    const surg = procs
      .filter(
        (i) =>
          /(surg|ectomy|otomy|ostomy|oplasty|repair|replacement|excision|appendic|cholecyst|herni|bypass|implant|caesarean|cesarean)/i.test(
            text(i),
          ) && !cath.includes(i),
      )
      .sort(byDateDesc);
    if (cath.length === 0 && surg.length === 0) {
      return notDocumented(items, "cath or surgery", ["document", "problem"]);
    }
    const lastCath = cath.find((c) => c.valueText) ?? cath[0];
    const rows: ProviderRow[] = surg.slice(0, 5).map((s) => ({
      title: procShortName(s),
      date: shortDate(s.date) || undefined,
      detail: procTakeaway(s) || undefined,
      citations: [cite(s)],
    }));
    if (surg.length === 0) rows.push({ title: "No prior surgeries documented", citations: [] });
    return build({
      headline: lastCath ? `Cath: ${cathHeadline(lastCath, cath)}` : "No cath documented",
      date: lastCath ? longDate(lastCath.date) : undefined,
      qualifier: `${surg.length} prior surger${surg.length === 1 ? "y" : "ies"}`,
      rows,
      citations: lastCath ? dedupe(cath.filter((c) => fmtDate(c.date) === fmtDate(lastCath.date)).map(cite)) : [],
    });
  }

  if (id === "last_cath") {
    const hits = items
      .filter(
        (i) =>
          i.category === "document" &&
          /(catheteri[sz]ation|coronary angio|\bcath\b|\bpci\b)/i.test(text(i)) &&
          !/urinary|foley|bladder/i.test(text(i)),
      )
      .sort(byDateDesc);
    if (hits.length === 0) return notDocumented(items, "cardiac cath", ["document", "problem"]);
    const lastDate = fmtDate(hits[0]!.date);
    const sameDay = hits.filter((h) => fmtDate(h.date) === lastDate);
    const report =
      sameDay.find((h) => h.provenance.kind === "fhir" && h.provenance.resourceType === "DiagnosticReport" && h.valueText) ??
      sameDay.find((h) => h.valueText) ??
      hits[0]!;
    const summary = cathSummary(report);
    return build({
      headline: cathHeadline(report, sameDay),
      date: longDate(report.date),
      lines: summary ? [summary] : [],
      citations: dedupe([report, ...sameDay.filter((h) => h !== report)].map(cite)),
    });
  }

  if (id === "recent_procedures") {
    const procs = items.filter((i) => i.category === "document");
    const recent = procs
      .filter((i) => i.date && fmtDate(i.date) >= SIX_MONTHS_AGO && fmtDate(i.date) <= CHART_AS_OF)
      .sort(byDateDesc);
    if (recent.length === 0) {
      const checked = procs.sort(byDateDesc).slice(0, 3);
      return build({
        headline: "No procedures in last 6 mo",
        qualifier: checked[0] ? `last: ${procShortName(checked[0])}, ${shortDate(checked[0].date)}` : `checked ${procs.length} reports`,
        tone: "muted",
        citations: dedupe(checked.map(cite)),
      });
    }
    const cathReport = recent.find((r) => /catheteri[sz]ation|coronary angio/i.test(r.title) && r.valueText);
    const rows: ProviderRow[] = recent.slice(0, 8).map((i) => ({
      title: procShortName(i),
      date: shortDate(i.date),
      detail: procTakeaway(i, cathReport) || undefined,
      citations: [cite(i)],
    }));
    return build({
      headline: `${recent.length} procedure${recent.length === 1 ? "" : "s"}`,
      qualifier: "last 6 mo",
      rows,
      citations: [],
    });
  }

  if (id === "recent_med_changes") {
    const meds = items.filter((i) => i.category === "medication");
    const recent = meds
      .filter((m) => m.date && fmtDate(m.date) >= SIX_MONTHS_AGO && fmtDate(m.date) <= CHART_AS_OF)
      .sort(byDateDesc);
    if (recent.length === 0) {
      const checked = meds.sort(byDateDesc).slice(0, 3);
      return build({
        headline: "No med changes in last 6 mo",
        qualifier: checked[0] ? `latest entry ${shortDate(checked[0].date)}` : `checked ${meds.length} meds`,
        tone: "muted",
        citations: dedupe(checked.map(cite)),
      });
    }
    const rows: ProviderRow[] = recent.slice(0, 8).map((m) => ({
      badge: changeOf(m),
      title: `${cleanDrug(m)}${m.status && m.status !== "active" ? ` (${m.status})` : ""}`,
      date: shortDate(m.date),
      citations: [cite(m)],
    }));
    return build({
      headline: `${recent.length} med change${recent.length === 1 ? "" : "s"}`,
      qualifier: "last 6 mo",
      rows,
      citations: [],
    });
  }

  if (id === "allergies") {
    const hits = items.filter((i) => i.category === "allergy");
    if (hits.length === 0) return notDocumented(items, "allergies", ["problem", "medication"]);
    return build({
      headline: `${hits.length} documented allerg${hits.length === 1 ? "y" : "ies"}`,
      tone: "alert",
      rows: hits.slice(0, 8).map((a) => ({ title: a.title, detail: a.valueText || undefined, citations: [cite(a)] })),
      citations: [],
    });
  }

  // meds
  const meds = items.filter((i) => i.category === "medication");
  const active = meds.filter((m) => /(active|intended|on-hold)/i.test(m.status ?? "active"));
  const dest = ctx.destinationItems ?? [];
  if (meds.length === 0 && dest.length === 0)
    return notDocumented(items, "medications", ["problem", "allergy"]);
  const inactive = meds.length - active.length;
  const rows: ProviderRow[] = [
    ...active.slice(0, 8).map((m) => ({ title: drugWithFreq(m), citations: [cite(m)] })),
    ...dest.slice(0, 2).map((m) => ({ title: cleanDrug(m), detail: "destination EHR", citations: [cite(m)] })),
  ];
  return build({
    headline: `${active.length} active med${active.length === 1 ? "" : "s"}`,
    qualifier: [inactive > 0 ? `${inactive} stopped/completed` : "", dest.length ? `+${dest.length} on destination EHR` : ""].filter(Boolean).join(" · ") || undefined,
    rows,
    citations: [],
  });
}
