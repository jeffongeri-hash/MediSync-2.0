/**
 * Display-only patient name formatting. Synthea appends digits to each name part
 * ("Gonzalo160 Wilford267 Hermiston71"); the UI shows "Gonzalo Hermiston".
 * Never use these for identity matching, stored data, or text sent to the model.
 */

/** Strip a Synthea numeric suffix from one name part ("Trevi\u00f1o536" -> "Trevi\u00f1o"). */
function stripSuffix(part: string): string {
  return part.replace(/(?<=\p{L})\d+$/u, "");
}

/**
 * Format a patient name for display: strip trailing digits from each part, then show
 * given name + family name (the middle name is dropped when there are 3 or more parts).
 * Null, undefined and blank input return "".
 */
export function formatDisplayName(name: string | null | undefined): string {
  if (name == null) return "";
  const parts = name
    .trim()
    .split(/\s+/)
    .map(stripSuffix)
    .filter((p) => p.length > 0);
  if (parts.length === 0) return "";
  if (parts.length >= 3) return parts[0] + " " + parts[parts.length - 1];
  return parts.join(" ");
}

// A Synthea name part: capital letter, at least one lowercase letter, optional trailing digits.
const PART = String.raw`\p{Lu}[\p{Ll}\p{M}](?:[\p{L}\p{M}'\u2019]|-(?=[\p{L}\p{M}]))*\d*`;
// 1-4 parts joined by spaces or underscores (underscores appear in Synthea file names).
const SEQUENCE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])` + PART + String.raw`(?:([ _])` + PART + String.raw`(?:\1` + PART + String.raw`){0,2})?(?![\p{L}\p{N}])`,
  "gu",
);

/**
 * Format every suffixed person name inside free text (answers, warnings, file names).
 * Only sequences where at least one part carries a numeric suffix are changed, so ordinary
 * prose, codes (NT-proBNP, COVID19, B12) and MRNs are left alone.
 */
export function formatDisplayNamesInText(text: string | null | undefined): string {
  if (!text) return text ?? "";
  return text.replace(SEQUENCE, (seq: string) => {
    const sep = seq.includes("_") ? "_" : " ";
    const parts = seq.split(/[ _]/);
    if (!parts.some((p) => /\d$/.test(p))) return seq;
    return formatDisplayName(parts.join(" ")).split(" ").join(sep);
  });
}
