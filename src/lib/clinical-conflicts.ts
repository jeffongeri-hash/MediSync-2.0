// Clinical conflict & duplicate detector comparing incoming FHIR bundle, OCR'd scanned documents,
// and destination/baseline EHR items before clinician Approve & Send.
import { ALLERGEN_TERMS, INGREDIENT_CLASSES } from "@/reconcile/drugs";
import type { ClinicalCategory, ClinicalSourceItem } from "./clinical-chart";

export type ConflictKind =
  | "allergy_medication"
  | "dose_mismatch"
  | "duplicate"
  | "missing_category";

export type ConflictSeverity = "critical" | "warning" | "info";

export type ClinicalConflict = {
  id: string;
  kind: ConflictKind;
  severity: ConflictSeverity;
  title: string;
  detail: string;
  recommendation: string;
  sourceItemIds: string[];
  citations: { id: string; label: string }[];
};

const EXTRA_DRUG_CLASSES: Record<string, string[]> = {
  amoxicillin: ["penicillin", "beta-lactam"],
  ampicillin: ["penicillin", "beta-lactam"],
  augmentin: ["penicillin", "beta-lactam"],
  "amoxicillin-clavulanate": ["penicillin", "beta-lactam"],
  "penicillin v": ["penicillin", "beta-lactam"],
  "penicillin g": ["penicillin", "beta-lactam"],
  piperacillin: ["penicillin", "beta-lactam"],
  naproxen: ["nsaid"],
  ketorolac: ["nsaid"],
  celecoxib: ["nsaid"],
  sulfamethoxazole: ["sulfonamide", "sulfa"],
  bactrim: ["sulfonamide", "sulfa"],
  ramipril: ["ace inhibitor"],
  benazepril: ["ace inhibitor"],
  metformin: ["biguanide"],
};

const EXTRA_ALLERGEN_CLASSES: Record<string, string[]> = {
  penicillin: ["penicillin"],
  penicillins: ["penicillin"],
  "beta-lactam": ["beta-lactam", "penicillin"],
  sulfa: ["sulfonamide", "sulfa"],
  sulfonamide: ["sulfonamide", "sulfa"],
  nsaid: ["nsaid"],
  nsaids: ["nsaid"],
  aspirin: ["salicylate", "nsaid"],
  "ace inhibitor": ["ace inhibitor"],
};

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeDrugKey(item: ClinicalSourceItem): string {
  const base = item.drugName ?? item.title;
  return normalizeText(base)
    .replace(/\b(oral|tablet|capsule|solution|er|xr|hcl|sodium|potassium)\b/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 2)
    .join(" ");
}

function normalizeProblemKey(title: string): string {
  return normalizeText(title)
    .replace(/\b(disorder|finding|chronic|acute|history of|essential|primary|unspecified|monitored during stay)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function drugClassesFor(drugKey: string): string[] {
  const classes = new Set<string>();
  const tokens = [drugKey, ...drugKey.split(" ")].filter(Boolean);
  for (const t of tokens) {
    for (const c of INGREDIENT_CLASSES[t] ?? []) classes.add(c);
    for (const c of EXTRA_DRUG_CLASSES[t] ?? []) classes.add(c);
  }
  return [...classes];
}

function allergyMatchesDrug(allergyText: string, drugKey: string): string | null {
  const normAllergy = normalizeText(allergyText);
  if (!normAllergy || !drugKey) return null;

  // Direct ingredient name match
  if (normAllergy.includes(drugKey) || drugKey.includes(normAllergy.split(" ")[0] ?? "")) {
    const firstWord = normAllergy.split(" ")[0] ?? "";
    if (firstWord.length >= 4 && drugKey.includes(firstWord)) {
      return firstWord;
    }
  }

  const drugClasses = new Set(drugClassesFor(drugKey));
  if (drugClasses.size === 0) return null;

  for (const [term, def] of Object.entries(ALLERGEN_TERMS)) {
    if (!normAllergy.includes(term)) continue;
    for (const cls of def.classes ?? []) {
      if (drugClasses.has(cls)) return cls;
    }
    for (const ing of def.ingredients ?? []) {
      if (drugKey.includes(ing)) return ing;
    }
  }

  for (const [term, classes] of Object.entries(EXTRA_ALLERGEN_CLASSES)) {
    if (!normAllergy.includes(term)) continue;
    for (const cls of classes) {
      if (drugClasses.has(cls)) return cls;
    }
  }

  return null;
}

function sourceLabel(src: ClinicalSourceItem["source"]): string {
  if (src === "ocr") return "Scanned PDF";
  if (src === "destination") return "Destination EHR";
  return "Incoming FHIR";
}

/**
 * Compares incoming FHIR items, OCR-extracted scanned document items, and destination EHR items
 * to surface allergy-medication conflicts, dose mismatches, duplicates, and missing categories.
 */
export function detectClinicalConflicts(params: {
  fhirItems: readonly ClinicalSourceItem[];
  ocrItems?: readonly ClinicalSourceItem[];
  destinationItems?: readonly ClinicalSourceItem[];
}): ClinicalConflict[] {
  const fhirItems = params.fhirItems ?? [];
  const ocrItems = params.ocrItems ?? [];
  const destinationItems = params.destinationItems ?? [];
  const allItems = [...fhirItems, ...ocrItems, ...destinationItems];

  const conflicts: ClinicalConflict[] = [];
  let seq = 1;

  // 1. Allergy–Medication Conflicts (CRITICAL)
  const allergies = allItems.filter((i) => i.category === "allergy");
  const meds = allItems.filter((i) => i.category === "medication");
  const seenAllergyPairs = new Set<string>();

  for (const med of meds) {
    const drugKey = normalizeDrugKey(med);
    if (!drugKey) continue;
    for (const allergy of allergies) {
      const matchedClass = allergyMatchesDrug(allergy.title, drugKey);
      if (!matchedClass) continue;
      const pairKey = `${drugKey}::${matchedClass}`;
      if (seenAllergyPairs.has(pairKey)) continue;
      seenAllergyPairs.add(pairKey);

      conflicts.push({
        id: `conflict-${seq++}`,
        kind: "allergy_medication",
        severity: "critical",
        title: `Allergy–Medication Conflict: ${med.drugName ?? med.title} vs ${allergy.title.split("—")[0]?.trim() ?? allergy.title}`,
        detail: `${sourceLabel(med.source)} lists "${med.title}", which belongs to the ${matchedClass} class and conflicts with documented allergy "${allergy.title}" (${sourceLabel(allergy.source)}).`,
        recommendation:
          "Hold dispensing/writeback of this medication and confirm a safe non-cross-reactive alternative with the prescribing clinician.",
        sourceItemIds: [med.id, allergy.id],
        citations: [
          { id: med.id, label: med.citationLabel },
          { id: allergy.id, label: allergy.citationLabel },
        ],
      });
    }
  }

  // 2. Medication Dose Mismatches & Duplicate Medications across sources
  const medsByDrug = new Map<string, ClinicalSourceItem[]>();
  for (const med of meds) {
    const key = normalizeDrugKey(med);
    if (!key) continue;
    medsByDrug.set(key, [...(medsByDrug.get(key) ?? []), med]);
  }

  for (const [drugKey, group] of medsByDrug.entries()) {
    if (group.length < 2) continue;
    const distinctSources = new Set(group.map((m) => m.source));
    if (distinctSources.size < 2) continue;

    const dosed = group.filter((m) => typeof m.doseMg === "number");
    const uniqueDoses = [...new Set(dosed.map((m) => m.doseMg))];
    if (uniqueDoses.length >= 2 && dosed.length >= 2) {
      const a = dosed[0]!;
      const b = dosed.find((m) => m.doseMg !== a.doseMg) ?? dosed[1]!;
      const displayDrug = drugKey.replace(/^\w/, (c) => c.toUpperCase());
      conflicts.push({
        id: `conflict-${seq++}`,
        kind: "dose_mismatch",
        severity: "warning",
        title: `Medication Dose Mismatch: ${displayDrug} (${a.doseText ?? `${a.doseMg} mg`} vs ${b.doseText ?? `${b.doseMg} mg`})`,
        detail: `${sourceLabel(a.source)} lists ${a.doseText ?? `${a.doseMg} mg`} while ${sourceLabel(b.source)} lists ${b.doseText ?? `${b.doseMg} mg`}.`,
        recommendation:
          "Reconcile the intended active dose with the patient and discharge summary before approving writeback.",
        sourceItemIds: [a.id, b.id],
        citations: [
          { id: a.id, label: a.citationLabel },
          { id: b.id, label: b.citationLabel },
        ],
      });
    } else {
      const a = group[0]!;
      const b = group.find((m) => m.source !== a.source) ?? group[1]!;
      const displayDrug = drugKey.replace(/^\w/, (c) => c.toUpperCase());
      conflicts.push({
        id: `conflict-${seq++}`,
        kind: "duplicate",
        severity: "info",
        title: `Duplicate Medication Across Sources: ${displayDrug}`,
        detail: `${displayDrug} appears in both ${sourceLabel(a.source)} and ${sourceLabel(b.source)}.`,
        recommendation: "Deduplicate so the target EHR receives one active medication entry.",
        sourceItemIds: [a.id, b.id],
        citations: [
          { id: a.id, label: a.citationLabel },
          { id: b.id, label: b.citationLabel },
        ],
      });
    }
  }

  // 3. Duplicate Problems across sources
  const problems = allItems.filter((i) => i.category === "problem");
  const seenProblemKeys = new Set<string>();
  for (let i = 0; i < problems.length; i++) {
    const a = problems[i]!;
    const keyA = normalizeProblemKey(a.title);
    if (keyA.length < 4) continue;
    for (let j = i + 1; j < problems.length; j++) {
      const b = problems[j]!;
      if (a.source === b.source) continue;
      const keyB = normalizeProblemKey(b.title);
      if (keyB.length < 4) continue;
      const matches = keyA === keyB || keyA.includes(keyB) || keyB.includes(keyA);
      if (!matches) continue;
      const dedupeKey = [keyA, keyB].sort().join("::");
      if (seenProblemKeys.has(dedupeKey)) continue;
      seenProblemKeys.add(dedupeKey);

      conflicts.push({
        id: `conflict-${seq++}`,
        kind: "duplicate",
        severity: "warning",
        title: `Duplicate Problem: ${a.title}`,
        detail: `"${a.title}" (${sourceLabel(a.source)}) overlaps with "${b.title}" (${sourceLabel(b.source)}).`,
        recommendation: "Merge into a single canonical Condition resource before sending to the target EHR.",
        sourceItemIds: [a.id, b.id],
        citations: [
          { id: a.id, label: a.citationLabel },
          { id: b.id, label: b.citationLabel },
        ],
      });
    }
  }

  // 4. Missing required clinical categories
  const required: { category: ClinicalCategory; label: string }[] = [
    { category: "problem", label: "Problems / Conditions" },
    { category: "medication", label: "Medications" },
    { category: "allergy", label: "Allergies" },
    { category: "lab", label: "Labs / Vitals" },
  ];
  const present = new Set(allItems.map((i) => i.category));
  const missing = required.filter((r) => !present.has(r.category));
  if (missing.length > 0) {
    conflicts.push({
      id: `conflict-${seq++}`,
      kind: "missing_category",
      severity: "info",
      title: `Missing Clinical ${missing.length === 1 ? "Category" : "Categories"}: ${missing.map((m) => m.label).join(", ")}`,
      detail: `No structured entries were found for ${missing.map((m) => m.label).join(", ")} across the incoming FHIR bundle or scanned documents.`,
      recommendation:
        "Confirm whether the patient truly has no entries in these categories or upload an outside PDF/fax before transfer.",
      sourceItemIds: [],
      citations: [],
    });
  }

  const order: Record<ConflictSeverity, number> = { critical: 0, warning: 1, info: 2 };
  return conflicts.sort((a, b) => order[a.severity] - order[b.severity]);
}
