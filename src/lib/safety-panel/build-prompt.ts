import type { ChartDoc, SearchResult } from "./chart-search";

export type PromptItem = { id: string; label: string; category: string; source: string; title: string; value: string | null; status: string | null };
export type PromptInput = {
  patient: { name: string; mrn: string; dob: string; gender: string; route: string };
  question: string;
  task: string;
  /** Items keyed by the document they came from. */
  itemsByDoc: ReadonlyMap<string, readonly PromptItem[]>;
};

/** JSON with a space after each comma and colon, the exact spacing the models were trained on. */
export function trainedJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(trainedJson).join(", ")}]`;
  if (v !== null && typeof v === "object") return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${trainedJson(x)}`).join(", ")}}`;
  return JSON.stringify(v);
}

/** The user message for the sidebar model: only the found lines, each with its original page and line number. */
export function buildUserMessage(input: PromptInput, docs: readonly ChartDoc[], found: SearchResult): string {
  const byDoc = new Map<string, string[]>();
  for (const e of found.excerpts) {
    const page = docs.find((d) => d.doc_id === e.doc_id)?.pages.find((p) => p.page === e.page);
    if (!page) continue;
    const out = byDoc.get(e.doc_id) ?? [];
    for (const n of e.lines) {
      const s = `p${e.page}.l${n}| ${page.lines[n - 1] ?? ""}`;
      if (!out.includes(s)) out.push(s);
    }
    byDoc.set(e.doc_id, out);
  }
  const documents = docs.flatMap((d) => {
    const lines = byDoc.get(d.doc_id);
    return lines ? [{ doc_id: d.doc_id, type: "ocr_fax", title: `${d.type} ${d.date}`, lines }] : [];
  });
  const items = documents.flatMap((d) => input.itemsByDoc.get(d.doc_id) ?? []);
  return trainedJson({ patient: input.patient, question: input.question, items, conflicts: [], ocrExcerpt: null, task: input.task, documents });
}

/** What the clinician sees about page identity. Page references only, never text from the pages. Null when there is nothing to say. */
export function hiddenPagesWarning(found: SearchResult): string | null {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  // Long lists are summarized: the first few pages, then how many more there are.
  const SHOWN = 6;
  const more = (n: number) => (n > SHOWN ? `; + ${n - SHOWN} more pages` : "");
  const list = (hs: SearchResult["hidden"]) => hs.slice(0, SHOWN).map((h) => `${h.doc_id} page ${h.page} (different ${h.reasons.join(" and ")})`).join("; ") + more(hs.length);
  const maybe = found.hidden.filter((h) => h.likelySamePatient);
  const other = found.hidden.filter((h) => !h.likelySamePatient);
  const say: string[] = [];
  if (maybe.length > 0) say.push(`${count(maybe.length, "page", "pages")} may be this patient's but did not fully match, and ${maybe.length === 1 ? "was" : "were"} not used: ${list(maybe)}. Please review first.`);
  if (other.length > 0) say.push(`${count(other.length, "page", "pages")} may belong to another patient and ${other.length === 1 ? "was" : "were"} not used: ${list(other)}. Please review.`);
  if (found.unidentified.length > 0) say.push(`${count(found.unidentified.length, "page has", "pages have")} no patient name, date of birth or record number and ${found.unidentified.length === 1 ? "was" : "were"} used: ${found.unidentified.slice(0, SHOWN).map((u) => `${u.doc_id} page ${u.page}`).join("; ")}${more(found.unidentified.length)}. Please confirm.`);
  if (!found.mrnChecked && say.length > 0) say.push("Record numbers were not checked because none were supplied for this patient.");
  return say.length > 0 ? say.join(" ") : null;
}
