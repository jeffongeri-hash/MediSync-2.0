/** "1 allergy", "2 allergies". Document type names are left as the source wrote them. */
export function countPhrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** "Documents: 18 Progress Notes, 9 Telephone Encounters". Highest count first, then name. */
export function documentSummary(labels: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const raw of labels) {
    const label = raw.trim() || "Document";
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  if (!counts.size) return "No documents were included in this transfer.";
  const parts = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label, n]) => `${n} ${label}`);
  return `Documents: ${parts.join(", ")}`;
}

/** Medication and immunization names, one item apart from the next. */
export function readableList(items: readonly string[]): string {
  return items.join("; ");
}
