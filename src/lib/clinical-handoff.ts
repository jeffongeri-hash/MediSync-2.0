// Concise provider-first clinical handoff / cardiac risk synthesis for the deterministic engine.
// Pulls key positive findings straight from the chart (problems, troponin + delta, NT-proBNP,
// LVEF/echo, cath/PCI/stent, blood thinners/antiplatelets, recent med changes, allergies).
// Synthetic data only.
import type { CitedBullet } from "./clinical-ai";
import type { ClinicalSourceItem, PatientClinicalContext } from "./clinical-chart";
import { longDate, shortDate, shortCiteLabel, SIX_MONTHS_AGO, CHART_AS_OF } from "./clinical-suggested";

const BLOOD_THINNERS =
  /\b(apixaban|eliquis|rivaroxaban|xarelto|dabigatran|pradaxa|edoxaban|savaysa|warfarin|coumadin|jantoven|enoxaparin|lovenox|heparin|fondaparinux|clopidogrel|plavix|ticagrelor|brilinta|prasugrel|effient|aspirin|dipyridamole)\b/i;

/** Clinical handoff / risk summary requests (not "draft a transfer note" requests). */
export function isClinicalHandoffSummary(question: string, explicitAction?: string): boolean {
  if (explicitAction === "transfer_note") return false;
  const q = question.toLowerCase();
  if (/\b(draft|write|prepare|generate|create)\b.*\b(transfer note|soap|discharge note)\b/.test(q)) return false;
  if (/\b(transfer note|soap note|discharge note)\b/.test(q) && !/handoff|hand-off|hand off/.test(q)) return false;
  if (/hand-?off|hand off/.test(q)) return true;
  if (/(cardiac|cardiology|cv)\s+risk/.test(q) && /(summar|overview|review)/.test(q)) return true;
  if (/(sign-?out|signout|sbar)\b/.test(q)) return true;
  return false;
}

const byDateDesc = (a: ClinicalSourceItem, b: ClinicalSourceItem) => (b.date ?? "").localeCompare(a.date ?? "");
const text = (i: ClinicalSourceItem) => `${i.title} ${i.valueText ?? ""} ${i.drugName ?? ""}`;
const cite = (i: ClinicalSourceItem) => ({ itemId: i.id, label: shortCiteLabel(i) });

function cleanDrug(m: ClinicalSourceItem) {
  return m.title
    .replace(/\s+(oral|injectable)?\s*(tablet|capsule|solution|injection)s?\b.*$/i, "")
    .replace(/\s+oral\b.*$/i, "")
    .trim();
}

function numOf(v?: string): number | null {
  const m = /(-?\d+(?:\.\d+)?)/.exec(v ?? "");
  return m ? Number(m[1]) : null;
}

function sentences(t: string) {
  return t
    .split(/(?<=\.)\s+|;\s*/)
    .map((s) => s.replace(/\.\s*$/, "").trim())
    .filter(Boolean);
}

export function buildClinicalHandoffSummary(
  ctx: PatientClinicalContext,
): { answer: string; bullets: CitedBullet[]; citations: { itemId: string; label: string }[] } {
  const items = [...(ctx.items ?? []), ...(ctx.ocrDocument?.extractedItems ?? [])];
  const bullets: CitedBullet[] = [];

  const problems = items.filter((i) => i.category === "problem" && !/(resolved|inactive)/i.test(i.status ?? "active"));
  const cardiacProblems = problems.filter((p) =>
    /(nstemi|stemi|myocardial|infarct|atrial|fibrillation|flutter|coronary|angina|heart failure|cardiomyopath|hypertension|hyperlipid|ischem)/i.test(p.title),
  );
  const shownProblems = (cardiacProblems.length ? cardiacProblems : problems).slice(0, 6);
  if (shownProblems.length) {
    bullets.push({
      text: `Active problems: ${shownProblems.map((p) => p.title).join("; ")}`,
      citations: shownProblems.map(cite),
    });
  }

  const trop = items.filter((i) => /troponin/i.test(text(i)) && i.category === "lab").sort(byDateDesc);
  if (trop.length) {
    const last = trop[0]!;
    const prev = trop.find((h) => h !== last && numOf(h.valueText) !== null);
    const lv = numOf(last.valueText);
    const pv = prev ? numOf(prev.valueText) : null;
    const high = /\(HIGH\)|\bhigh\b/i.test(last.valueText ?? "") ? " (HIGH)" : "";
    let delta = "";
    if (lv !== null && pv !== null && prev) {
      const d = Math.round((lv - pv) * 10) / 10;
      delta = `; delta ${d >= 0 ? "+" : "−"}${Math.abs(d)} from ${pv} (${shortDate(prev.date)})`;
    }
    bullets.push({
      text: `Troponin: ${last.valueText ?? last.title}${high && !/high/i.test(last.valueText ?? "") ? high : ""} on ${longDate(last.date)}${delta}`,
      citations: [last, ...(prev ? [prev] : [])].map(cite),
    });
  }

  const bnp = items.filter((i) => /(nt-?\s?pro\s?bnp|\bbnp\b|natriuretic)/i.test(text(i))).sort(byDateDesc);
  if (bnp.length) {
    const last = bnp[0]!;
    bullets.push({
      text: `NT-proBNP: ${last.valueText ?? last.title} on ${longDate(last.date)}`,
      citations: [cite(last)],
    });
  }

  const echo = items
    .filter((i) => /(echocardiogra|\becho\b|transthoracic|transesophageal|\btte\b|\btee\b)/i.test(i.title))
    .sort(byDateDesc);
  if (echo.length) {
    const e = echo[0]!;
    const v = (e.valueText ?? "").trim();
    bullets.push({
      text: `Echo (${shortDate(e.date)}): ${sentences(v).join("; ") || e.title}`,
      citations: [cite(e)],
    });
  } else {
    const lvef = items.filter((i) => /(lvef|ejection fraction)/i.test(text(i))).sort(byDateDesc)[0];
    if (lvef) bullets.push({ text: `LVEF: ${lvef.valueText ?? lvef.title}`, citations: [cite(lvef)] });
  }

  const cath = items
    .filter(
      (i) =>
        /(catheteri[sz]ation|coronary angio|\bpci\b|\bstent|\bdes\b|cabg|bypass)/i.test(text(i)) &&
        !/urinary|foley/i.test(text(i)) &&
        i.category !== "medication",
    )
    .sort(byDateDesc);
  if (cath.length) {
    const parts = cath.slice(0, 3).map((c) => {
      const detail = sentences(c.valueText ?? "").slice(0, 2).join("; ");
      return `${c.title.replace(/\s*\((procedure|regime\/therapy)\)\s*$/i, "")} (${shortDate(c.date)})${detail ? `: ${detail}` : ""}`;
    });
    bullets.push({ text: `Cath / PCI / stent: ${parts.join(" | ")}`, citations: cath.slice(0, 3).map(cite) });
  }

  const meds = items.filter((i) => i.category === "medication");
  const active = meds.filter((m) => /(active|intended|on-hold)/i.test(m.status ?? "active"));
  const thinners = active.filter((m) => BLOOD_THINNERS.test(text(m)));
  if (thinners.length) {
    bullets.push({
      text: `Blood thinners / antiplatelets (active): ${thinners.map(cleanDrug).join("; ")}`,
      citations: thinners.map(cite),
    });
  } else if (meds.length) {
    bullets.push({ text: "Blood thinners / antiplatelets: none active on the medication list", citations: [] });
  }

  const changed = meds
    .filter(
      (m) =>
        (m.date ?? "") >= SIX_MONTHS_AGO &&
        (m.date ?? "") <= CHART_AS_OF + "T23:59:59" &&
        /\b(started|stopped|discontinued|increased|decreased|intensified|reduced|changed|adjusted)\b/i.test(m.valueText ?? ""),
    )
    .sort(byDateDesc);
  if (changed.length) {
    bullets.push({
      text: `Recent med changes (last 6 mo): ${changed
        .slice(0, 6)
        .map((m) => {
          const verb = /\b(started|stopped|discontinued|increased|decreased|intensified|reduced|changed|adjusted)\b/i.exec(m.valueText ?? "");
          return `${cleanDrug(m)} — ${verb ? verb[1]!.toLowerCase() : "changed"} ${shortDate(m.date)}`.trim();
        })
        .join("; ")}`,
      citations: changed.slice(0, 6).map(cite),
    });
  }

  const allergies = items.filter((i) => i.category === "allergy");
  bullets.push({
    text: allergies.length
      ? `Allergies: ${allergies.map((a) => a.title).join("; ")}`
      : "Allergies: none documented",
    citations: allergies.map(cite),
  });

  const seen = new Set<string>();
  const citations = bullets.flatMap((b) => b.citations).filter((c) => (seen.has(c.itemId) ? false : (seen.add(c.itemId), true)));
  const top = cardiacProblems[0]?.title;
  return {
    answer: `Cardiology handoff — cardiac risk summary${top ? ` (${top})` : ""}:`,
    bullets,
    citations,
  };
}
