// Plain-text note for the chart. The header names the upload. Every line of the extraction is kept.
// A section break is inserted only in front of a heading that is already a line of the source.

const HEADINGS = new Set([
  "chief complaint",
  "cc",
  "history of present illness",
  "hpi",
  "past medical history",
  "pmh",
  "medications",
  "medication list",
  "allergies",
  "allergy",
  "review of systems",
  "ros",
  "physical exam",
  "physical examination",
  "exam",
  "assessment",
  "plan",
  "assessment and plan",
  "a/p",
  "subjective",
  "objective",
  "impression",
  "hospital course",
  "discharge diagnosis",
  "discharge diagnoses",
  "procedure",
  "findings",
  "recommendation",
  "recommendations",
  "history",
  "social history",
  "family history",
  "vital signs",
  "vitals",
]);

/** The source line, when the whole line is a known heading and nothing longer. */
export function headingLine(line: string): string | null {
  const trimmed = line.trim().replace(/:+$/, "").trim();
  if (!trimmed || trimmed.length > 60 || /[.!?]/.test(trimmed)) return null;
  return HEADINGS.has(trimmed.toLowerCase()) ? trimmed : null;
}

export function buildOutsideNote(input: { filename: string; uploadedAt: Date; text: string }): {
  text: string;
  sections: string[];
} {
  const filename = input.filename.replace(/[\r\n]/g, "").slice(0, 120);
  const uploaded = input.uploadedAt.toISOString().slice(0, 10);
  const lines = input.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const sections: string[] = [];
  const body: string[] = [];
  for (const line of lines) {
    const heading = headingLine(line);
    if (heading) {
      sections.push(heading);
      if (body.length > 0 && body[body.length - 1] !== "") body.push("");
    }
    body.push(line);
  }
  const text = [
    "Outside record",
    `Source: ${filename}`,
    `Uploaded: ${uploaded}`,
    "",
    body
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trimEnd(),
  ]
    .join("\n")
    .trimEnd();
  return { text: `${text}\n`, sections };
}
