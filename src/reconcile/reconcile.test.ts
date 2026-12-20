import { afterEach, describe, expect, it } from "vitest";
import { templateResponder, type Responder } from "@/ai/responders";
import { setLogSink } from "@/log";
import { SYSTEM } from "@/mapping/systems";
import { buildReconciliation, clinicianLabel, distinctFlags, type Reconciliation } from "@/reconcile/build";
import { allergenProfile, drugProfile } from "@/reconcile/drugs";
import { currentAsOf, defaultCutoff, toReconRow, type SourceRow } from "@/reconcile/rows";
import { defaultResponder, summarizeReconciliation } from "@/reconcile/run";

const CUTOFF = new Date("2025-01-01T00:00:00Z");
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

function condition(
  format: SourceRow["format"],
  code: string,
  display: string,
  o: { status?: string; onset?: string; abated?: string; dupOf?: string; system?: string } = {},
): SourceRow {
  const system = o.system ?? SYSTEM.SNOMED;
  return {
    id: id(),
    resourceType: "Condition",
    format,
    duplicateOfId: o.dupOf ?? null,
    codeSystem: system,
    code,
    resource: {
      resourceType: "Condition",
      clinicalStatus: { coding: [{ code: o.status ?? "active" }] },
      code: { coding: [{ system, code, display }] },
      onsetDateTime: o.onset ?? "2020-03-01T10:00:00Z",
      ...(o.abated ? { abatementDateTime: o.abated } : {}),
    },
  };
}

function med(
  format: SourceRow["format"],
  code: string,
  o: { status?: string; start?: string; dose?: number; dupOf?: string } = {},
): SourceRow {
  const start = o.start ?? "2020-03-01T10:00:00Z";
  const dosage =
    o.dose === undefined ? [] : [{ doseAndRate: [{ doseQuantity: { value: o.dose } }] }];
  const medicationCodeableConcept = { coding: [{ system: SYSTEM.RXNORM, code }] };
  return {
    id: id(),
    resourceType: format === "CCDA" ? "MedicationStatement" : "MedicationRequest",
    format,
    duplicateOfId: o.dupOf ?? null,
    codeSystem: SYSTEM.RXNORM,
    code,
    resource:
      format === "CCDA"
        ? {
            status: o.status ?? "active",
            medicationCodeableConcept,
            effectivePeriod: { start },
            dosage,
          }
        : {
            status: o.status ?? "active",
            medicationCodeableConcept,
            authoredOn: start,
            dosageInstruction: dosage,
          },
  };
}

function allergy(
  format: SourceRow["format"],
  system: string,
  code: string,
  display: string,
): SourceRow {
  return {
    id: id(),
    resourceType: "AllergyIntolerance",
    format,
    duplicateOfId: null,
    codeSystem: system,
    code,
    resource: {
      clinicalStatus: { coding: [{ code: "active" }] },
      code: { coding: [{ system, code, display }] },
      recordedDate: "2019-01-01T00:00:00Z",
    },
  };
}

const flagCodes = (r: Reconciliation) =>
  distinctFlags(r.items)
    .map((f) => f.code)
    .sort();
const cited = (r: Reconciliation) => new Set([...r.current, ...r.incoming].map((x) => x.id));

describe("current chart as of the cutoff", () => {
  it("drops rows asserted after the cutoff and re-opens conditions that abated after it", () => {
    const later = condition("FHIR_BUNDLE", "10509002", "Acute bronchitis (disorder)", {
      onset: "2025-06-01T00:00:00Z",
    });
    const abatedLater = condition("FHIR_BUNDLE", "40055000", "Chronic sinusitis (disorder)", {
      status: "resolved",
      abated: "2025-02-01T00:00:00Z",
    });
    const rows = currentAsOf(
      [later, abatedLater].map((r) => toReconRow(r, "current")),
      CUTOFF,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: abatedLater.id,
      status: "active",
      end: null,
      asOfCutoff: true,
    });
  });

  it("defaults the cutoff to twelve months before the last encounter", () => {
    expect(defaultCutoff(new Date("2026-10-03T07:47:29Z")).toISOString()).toBe(
      "2025-10-03T07:47:29.000Z",
    );
  });
});

describe("medication display", () => {
  it("uses the drug name on an unresolved Epic medicationReference", () => {
    const row = toReconRow(
      {
        id: "00000000-0000-4000-8000-000000000099",
        resourceType: "MedicationRequest",
        format: "FHIR_BUNDLE",
        duplicateOfId: null,
        codeSystem: null,
        code: null,
        resource: {
          resourceType: "MedicationRequest",
          status: "on-hold",
          medicationReference: { reference: "Medication/eMed", display: "albuterol 2.5 mg/3 mL nebulizer" },
          dosageInstruction: [{ text: "nebulized", doseAndRate: [{ doseQuantity: { value: 2.5, unit: "mg" } }] }],
        },
      },
      "incoming",
    );
    expect(row.display).toBe("albuterol 2.5 mg/3 mL nebulizer");
    expect(row.dose).toBe("2.5 mg");
    expect(row.dosageText).toBe("nebulized");
  });
});

describe("buildReconciliation", () => {
  it("keeps a FHIR chart from another EHR on the incoming side when the rows are marked", () => {
    const current = condition("FHIR_BUNDLE", "59621000", "Essential hypertension (disorder)");
    const fromEpic = condition("FHIR_BUNDLE", "44054006", "Diabetes mellitus type 2");
    const r = buildReconciliation(
      [
        { ...current, side: "current" },
        { ...fromEpic, side: "incoming" },
      ],
      CUTOFF,
    );
    expect(r.current.map((row) => row.code)).toEqual(["59621000"]);
    expect(r.incoming.map((row) => row.code)).toEqual(["44054006"]);
    expect(r.items.map((it) => it.match).sort()).toEqual(["CURRENT_ONLY", "NEW"]);
    expect(r.items.find((it) => it.match === "NEW")?.incoming?.id).toBe(fromEpic.id);
  });

  it("pairs by dedupe link, then code and day; the rest is NEW or CURRENT_ONLY", () => {
    const cur = condition("FHIR_BUNDLE", "59621000", "Essential hypertension (disorder)");
    const linked = condition("CCDA", "59621000", "Essential hypertension (disorder)", {
      dupOf: cur.id,
    });
    const cur2 = condition("FHIR_BUNDLE", "55822004", "Hyperlipidemia (disorder)");
    const sameDay = condition("CCDA", "55822004", "Hyperlipidemia (disorder)");
    const onlyCurrent = condition("FHIR_BUNDLE", "271737000", "Anemia (disorder)");
    const onlyIncoming = condition("CCDA", "10509002", "Acute bronchitis (disorder)", {
      status: "resolved",
      onset: "2025-05-01T00:00:00Z",
      abated: "2025-05-20T00:00:00Z",
    });
    const r = buildReconciliation([cur, linked, cur2, sameDay, onlyCurrent, onlyIncoming], CUTOFF);
    const byIncoming = new Map(r.items.map((it) => [it.incoming?.id ?? it.current!.id, it]));
    expect(byIncoming.get(linked.id)).toMatchObject({
      match: "SAME",
      category: "PROBLEM",
      current: { id: cur.id },
    });
    expect(byIncoming.get(sameDay.id)).toMatchObject({ match: "SAME", current: { id: cur2.id } });
    expect(byIncoming.get(onlyCurrent.id)).toMatchObject({ match: "CURRENT_ONLY", incoming: null });
    expect(byIncoming.get(onlyIncoming.id)).toMatchObject({
      match: "NEW",
      category: "PMH",
      current: null,
    });
    expect(r.items.map((it) => it.ordinal)).toEqual(r.items.map((_, i) => i));
  });

  it("pairs the same code on another day, and the same note text when there is no code", () => {
    const cur = condition("FHIR_BUNDLE", "59621000", "Essential hypertension (disorder)", {
      onset: "2019-01-01T00:00:00Z",
    });
    const later = condition("CCDA", "59621000", "Essential hypertension (disorder)", {
      onset: "2024-06-01T00:00:00Z",
    });
    const note = (format: SourceRow["format"], text: string): SourceRow => ({
      id: id(),
      resourceType: "DocumentReference",
      format,
      duplicateOfId: null,
      codeSystem: null,
      code: null,
      resource: { resourceType: "DocumentReference", status: "current", description: text, type: { text } },
    });
    const curNote = note("FHIR_BUNDLE", "Progress note walking independently");
    const incNote = note("CCDA", "Progress note walking independently");
    const refused = {
      id: id(),
      resourceType: "Immunization" as const,
      format: "CCDA" as const,
      duplicateOfId: null,
      codeSystem: SYSTEM.CVX,
      code: "08",
      resource: {
        resourceType: "Immunization",
        status: "not-done",
        vaccineCode: { coding: [{ system: SYSTEM.CVX, code: "08", display: "Hep B" }] },
        occurrenceDateTime: "2020-01-01",
      },
    };
    const r = buildReconciliation([cur, later, curNote, incNote, refused], CUTOFF);
    expect(r.items.find((it) => it.incoming?.id === later.id)?.current?.id).toBe(cur.id);
    expect(r.items.find((it) => it.incoming?.id === incNote.id)?.match).toBe("SAME");
    const shot = r.items.find((it) => it.incoming?.id === refused.id)!;
    expect(shot.match).toBe("NEW");
    expect(clinicianLabel(shot)).toBe("Discontinued");
    expect(shot.category).toBe("IMMUNIZATION");
  });

  it("flags a status flip, date and dose differences, and detail only the incoming copy has", () => {
    const cur = condition("FHIR_BUNDLE", "233678006", "Childhood asthma (disorder)");
    const inc = condition("CCDA", "233678006", "Childhood asthma (disorder)", {
      status: "resolved",
      onset: "2020-04-01T10:00:00Z",
      abated: "2024-06-01T00:00:00Z",
      dupOf: cur.id,
    });
    const curMed = med("FHIR_BUNDLE", "314076", { dose: 1 });
    const incMed = med("CCDA", "314076", { dose: 2, dupOf: curMed.id });
    const curMed2 = med("FHIR_BUNDLE", "313782", { status: "completed" });
    const incMed2 = med("CCDA", "313782", { status: "completed", dose: 1, dupOf: curMed2.id });
    const r = buildReconciliation([cur, inc, curMed, incMed, curMed2, incMed2], CUTOFF);
    expect(flagCodes(r)).toEqual([
      "adds_detail",
      "date_conflict",
      "dose_change",
      "status_conflict",
    ]);
    expect(r.items.find((it) => it.current?.id === cur.id)).toMatchObject({
      match: "CHANGED",
      category: "PROBLEM",
    });
    for (const f of distinctFlags(r.items)) expect(f.sourceIds).toHaveLength(2);
  });

  it("flags an allergy against an active medication, by ingredient and by class", () => {
    const aspirinAllergy = allergy("FHIR_BUNDLE", SYSTEM.RXNORM, "1191", "Aspirin");
    const aspirin = med("CCDA", "1191");
    const penicillinAllergy = allergy(
      "CCDA",
      SYSTEM.SNOMED,
      "91936005",
      "Allergy to penicillin (finding)",
    );
    const amoxicillin = med("FHIR_BUNDLE", "562251");
    const stopped = med("FHIR_BUNDLE", "834061", { status: "stopped" });
    const r = buildReconciliation(
      [aspirinAllergy, aspirin, penicillinAllergy, amoxicillin, stopped],
      CUTOFF,
    );
    const conflicts = distinctFlags(r.items).filter((f) => f.code === "allergy_med_conflict");
    expect(conflicts.map((f) => f.sourceIds)).toEqual(
      expect.arrayContaining([
        [aspirinAllergy.id, aspirin.id],
        [penicillinAllergy.id, amoxicillin.id],
      ]),
    );
    expect(conflicts).toHaveLength(2); // the stopped penicillin V is not active
    expect(conflicts.every((f) => f.severity === "high")).toBe(true);
  });

  it("flags active medications that share a strength, an ingredient or a class", () => {
    const lis10 = med("FHIR_BUNDLE", "314076");
    const lis20 = med("CCDA", "314077");
    const percocet = med("FHIR_BUNDLE", "1049625");
    const norco = med("CCDA", "856987");
    const r = buildReconciliation([lis10, lis20, percocet, norco], CUTOFF);
    const flags = distinctFlags(r.items);
    expect(flags.find((f) => f.code === "dose_change")?.sourceIds).toEqual([lis10.id, lis20.id]);
    const dup = flags.find((f) => f.code === "therapeutic_duplication");
    expect(dup?.message).toContain("acetaminophen, opioid");
  });

  it("flags an unmatched incoming condition that the crosswalk maps to a current one", () => {
    const cur = condition("FHIR_BUNDLE", "59621000", "Essential hypertension (disorder)");
    const icd = condition("CCDA", "I10", "Essential (primary) hypertension", {
      system: SYSTEM.ICD10CM,
    });
    const r = buildReconciliation([cur, icd], CUTOFF);
    expect(distinctFlags(r.items)).toEqual([
      expect.objectContaining({ code: "possible_duplicate", sourceIds: [cur.id, icd.id] }),
    ]);
  });

  it("only ever cites rows that are in the reconciliation", () => {
    const rows = [
      condition("FHIR_BUNDLE", "59621000", "Essential hypertension (disorder)"),
      med("FHIR_BUNDLE", "314076"),
      med("CCDA", "314077"),
      allergy("CCDA", SYSTEM.RXNORM, "1191", "Aspirin"),
      med("CCDA", "1191"),
    ];
    const r = buildReconciliation(rows, CUTOFF);
    const known = cited(r);
    for (const f of distinctFlags(r.items))
      for (const s of f.sourceIds) expect(known.has(s)).toBe(true);
  });
});

describe("local drug table", () => {
  it("resolves products to ingredients and classes, and allergens by code or text", () => {
    expect(drugProfile(SYSTEM.RXNORM, "1049625")).toEqual({
      ingredients: ["acetaminophen", "oxycodone"],
      classes: ["opioid"],
    });
    expect(drugProfile(SYSTEM.RXNORM, "999999")).toBeNull();
    expect(allergenProfile(SYSTEM.SNOMED, "x", "Penicillin (substance)")).toEqual({
      ingredients: [],
      classes: ["penicillin"],
    });
    expect(allergenProfile(SYSTEM.SNOMED, "3718001", "Cow's milk (substance)")).toBeNull();
  });
});

describe("defaultResponder", () => {
  it("uses Claude only when a key is configured, with the model override, else the labelled template", () => {
    expect(defaultResponder({})).toMatchObject({ name: "template", model: null });
    expect(defaultResponder({ ANTHROPIC_API_KEY: "" })).toMatchObject({ name: "template" });
    expect(defaultResponder({ ANTHROPIC_API_KEY: "test-key" })).toMatchObject({
      name: "anthropic",
      model: "claude-sonnet-5-5",
    });
    expect(
      defaultResponder({ ANTHROPIC_API_KEY: "test-key", ANTHROPIC_MODEL: "claude-opus-5-5" }),
    ).toMatchObject({ name: "anthropic", model: "claude-opus-5-5" });
  });
});

describe("Claude summary fallback", () => {
  let restore: (() => void) | null = null;
  const capture = () => {
    const lines: string[] = [];
    restore = setLogSink((line) => lines.push(line));
    return lines;
  };
  afterEach(() => restore?.());

  const sample = () =>
    buildReconciliation([condition("FHIR_BUNDLE", "714628002", "Prediabetes (finding)")], CUTOFF);

  const failing = (error: string, name: Responder["name"] = "anthropic"): Responder => ({
    name,
    model: "claude-sonnet-5-5",
    async respond() {
      return {
        responder: name,
        model: "claude-sonnet-5-5",
        servedModel: null,
        raw: null,
        stopReason: null,
        error,
        usage: null,
      };
    },
  });

  it("keeps a successful Claude summary", async () => {
    const lines = capture();
    const live: Responder = { ...templateResponder(), name: "anthropic", model: "test-model" };
    const chosen = await summarizeReconciliation(sample(), live);
    expect(chosen.fallbackError).toBeNull();
    expect(chosen.responder.name).toBe("anthropic");
    expect(chosen.result.checked.claims.some((c) => c.valid)).toBe(true);
    expect(chosen.disclosure).toMatchObject({ model: "test-model" });
    expect(lines).toEqual([]);
  });

  it("falls back to the rule-built summary when Claude rejects the key or the call fails", async () => {
    const lines = capture();
    for (const error of ["authentication", "connection"]) {
      const chosen = await summarizeReconciliation(sample(), failing(error));
      expect(chosen.responder.name).toBe("template");
      expect(chosen.fallbackError).toBe(error);
      expect(chosen.result.checked.error).toBeNull();
      expect(chosen.result.checked.claims.length).toBeGreaterThan(0);
      expect(chosen.result.checked.claims.every((c) => c.valid)).toBe(true);
      expect(chosen.disclosure?.model).toBe("claude-sonnet-5-5");
    }
    const logged = lines.map((line) => JSON.parse(line) as { event: string; code: string });
    expect(logged).toEqual([
      expect.objectContaining({ event: "reconcile.claude_fallback", code: "authentication" }),
      expect.objectContaining({ event: "reconcile.claude_fallback", code: "connection" }),
    ]);
  });

  it("logs a classified code and drops free text that could carry record content", async () => {
    const lines = capture();
    const chosen = await summarizeReconciliation(
      sample(),
      failing("bad_request: Jesús618 born 1961-03-02"),
    );
    expect(chosen.fallbackError).toBe("bad_request");
    expect(chosen.result.checked.claims.every((c) => c.valid)).toBe(true);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      level: "warn",
      event: "reconcile.claude_fallback",
      code: "bad_request",
    });
    expect(lines[0]).not.toMatch(/Jes|1961/);
  });

  it("leaves a recorded replay failure alone", async () => {
    const lines = capture();
    const chosen = await summarizeReconciliation(sample(), failing("authentication", "replay"));
    expect(chosen.fallbackError).toBeNull();
    expect(chosen.responder.name).toBe("replay");
    expect(chosen.disclosure).toBeNull();
    expect(chosen.result.checked.claims).toEqual([]);
    expect(lines).toEqual([]);
  });
});
