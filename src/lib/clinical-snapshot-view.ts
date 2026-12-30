// Provider-first layout for specialty snapshot Q&A (Chest Pain, Elderly Fall, OB/GYN, Pediatrics).
// Headline takeaway first, compact lines/rows with badges for key values, deltas and alerts,
// and short clickable citation pills. Abstention answers ("Not documented in the available chart.")
// are rendered as a muted headline and never replaced by snapshot content.
import type { ProviderAnswerView, ProviderCitation, ProviderRow } from "./clinical-suggested";
import type {
  ClinicalSnapshot,
  LabTile,
  ReportTile,
  SnapshotAnswer,
  SnapshotEvidence,
} from "./clinical-snapshot";
import type { ElderlyFallSnapshot, ObgynSnapshot, PediatricsSnapshot } from "./clinical-specialties";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function viewDate(d?: string | null): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? "");
  return m ? MONTHS[Number(m[2]) - 1] + " " + Number(m[3]) + ", " + m[1] : d || undefined;
}

function pill(e: SnapshotEvidence): string {
  const p = e.provenance;
  if (p.kind === "ocr") return "Fax";
  switch (p.resourceType) {
    case "Observation":
      return "Lab";
    case "MedicationRequest":
    case "MedicationStatement":
    case "MedicationDispense":
      return "Med";
    case "Procedure":
      return /echo/i.test(e.citationLabel) ? "Echo" : "Proc";
    case "DiagnosticReport":
      return /echo/i.test(e.citationLabel) ? "Echo" : /cath|angio/i.test(e.citationLabel) ? "Cath" : /ultrasound|tvus/i.test(e.citationLabel) ? "US" : "Report";
    case "AllergyIntolerance":
      return "Allergy";
    case "Immunization":
      return "Imm";
    case "DocumentReference":
      return "Note";
    case "Patient":
      return "Chart";
    default:
      return "FHIR";
  }
}

const c = (e: SnapshotEvidence | undefined | null): ProviderCitation[] => (e ? [{ itemId: e.id, label: pill(e) }] : []);

function dedupe(cs: ProviderCitation[]): ProviderCitation[] {
  const seen = new Set<string>();
  return cs.filter((x) => (seen.has(x.itemId) ? false : (seen.add(x.itemId), true)));
}

function finish(view: ProviderAnswerView, answer: SnapshotAnswer): SnapshotAnswer {
  const citations = dedupe([...view.citations, ...(view.rows ?? []).flatMap((r) => r.citations)]);
  return { ...answer, view: { ...view, citations } };
}

export function isAbstention(answer: SnapshotAnswer): boolean {
  return /^not documented in the available chart/i.test(answer.answer.trim());
}

function abstentionView(answer: SnapshotAnswer): SnapshotAnswer {
  const lines = answer.bullets.map((b) => b.text);
  return finish({ headline: "Not documented in the available chart.", tone: "muted", lines, citations: [] }, answer);
}

const missing = (s: string | undefined | null) => !s || /not documented|^no |none found|not found/i.test(s);

// ---------------------------------------------------------------------------
// Chest Pain
// ---------------------------------------------------------------------------

function labRow(t: LabTile, label: string): ProviderRow {
  if (!t.latest) return { title: label, detail: "Not documented", citations: [] };
  const flag = t.latest.flag === "high" ? "↑ HIGH" : t.latest.flag === "low" ? "↓ LOW" : "";
  const delta = t.previous && t.deltaText ? " · " + t.deltaText + (t.intervalText ? " (" + t.intervalText + ")" : "") : "";
  return {
    title: label + " " + t.latest.display + (flag ? " " + flag : ""),
    date: viewDate(t.latest.dateTime),
    detail: (t.latest.referenceText ? "ref " + t.latest.referenceText : "") + delta || undefined,
    citations: dedupe([...c(t.latest.evidence), ...c(t.previous?.evidence)]),
  };
}

function reportRow(t: ReportTile): ProviderRow {
  const none = t.evidence.length === 0;
  return {
    title: t.title.replace(/^Last /, "") + ": " + (none ? "Not documented" : t.headline + (t.headlineSub ? " (" + t.headlineSub + ")" : "")),
    date: viewDate(t.date),
    detail: none ? undefined : t.findings.map((f) => f.text).join(" · ") || undefined,
    citations: c(t.evidence[0]),
  };
}

function chestPainView(question: string, s: ClinicalSnapshot, a: SnapshotAnswer): ProviderAnswerView {
  const q = question.toLowerCase();
  const rows: ProviderRow[] = [];
  const lines: string[] = [];
  const asksTrop = /troponin/.test(q);
  const asksNtp = /(nt-?pro|bnp|natriuretic)/.test(q);
  const asksEcho = /(echo|lvef|ejection|ventric)/.test(q);
  const asksCath = /(cath|angiogra|stent|rca|lad)/.test(q);
  const asksSurg = /(surg|procedure|operative|cholecyst|hernia|pci)/.test(q);
  const asksThinners = /(blood thinner|anticoag|antiplatelet|apixaban|eliquis|clopidogrel|plavix|aspirin|doac|bleed|reversal|before cath)/.test(q);
  const asksRecent = /(last|recent|past)\s*(6|six)\s*months/.test(q);
  const asksMedChanges = /(med(ication)?s?\s*change|changes?\s*(to|in)\s*(the\s*)?(meds|medications)|recent med)/.test(q);
  const overview = /(workup|snapshot|overview|summar)/.test(q) || !(asksTrop || asksNtp || asksEcho || asksCath || asksSurg || asksThinners || asksRecent || asksMedChanges);

  const thinnerRows = (): ProviderRow[] =>
    s.bloodThinners.map((b) => ({
      title: (b.name + " " + b.sig).trim(),
      detail: [b.classLabel, b.indication, b.lastFilledText].filter(Boolean).join(" · ") || undefined,
      citations: c(b.evidence),
    }));
  const surgeryRows = (list = s.surgeries): ProviderRow[] =>
    list.map((x) => ({ title: x.name, date: viewDate(x.date) ?? x.dateLabel, detail: x.evidence.sourceEhr, citations: c(x.evidence) }));

  if (overview) {
    const alerts: string[] = [];
    if (s.troponin.latest?.flag === "high") alerts.push("troponin ↑");
    if (s.ntProbnp.latest?.flag === "high") alerts.push("NT-proBNP ↑");
    if (s.bloodThinners.length) alerts.push(s.bloodThinners.length + " blood thinner" + (s.bloodThinners.length === 1 ? "" : "s"));
    rows.push(labRow(s.troponin, "Troponin"), labRow(s.ntProbnp, "NT-proBNP"), reportRow(s.echocardiogram), reportRow(s.cardiacCath));
    rows.push(
      s.surgeries.length
        ? { title: "Surgeries/procedures: " + s.surgeries.map((x) => x.name + " (" + x.date.slice(0, 4) + ")").join("; "), citations: dedupe(s.surgeries.flatMap((x) => c(x.evidence))) }
        : { title: "Surgeries/procedures: none documented", citations: [] },
    );
    if (s.bloodThinners.length) rows.push(...thinnerRows());
    else rows.push({ title: "Blood thinners: none active", citations: [] });
    if (s.bloodThinnerSafety) lines.push("⚠️ " + s.bloodThinnerSafety.text);
    return {
      headline: "Chest pain workup" + (alerts.length ? " — " + alerts.join(" · ") : ""),
      tone: alerts.some((x) => x.includes("↑")) || s.bloodThinnerSafety?.level === "critical" ? "alert" : "default",
      rows,
      lines,
      citations: [],
    };
  }

  if (asksRecent) {
    return { headline: a.answer.replace(/:$/, ""), rows: a.bullets.map((b) => ({ title: b.text, citations: b.citations })), citations: [] };
  }
  if (asksMedChanges) {
    return {
      headline: s.bloodThinners.length ? "Blood thinners / cardiac meds on reconciled list" : "No recent medication changes documented",
      rows: thinnerRows(),
      citations: [],
    };
  }
  if (asksThinners && !asksTrop && !asksEcho) {
    return {
      headline: s.bloodThinners.length ? "Yes — " + s.bloodThinners.length + " blood thinner" + (s.bloodThinners.length === 1 ? "" : "s") : "No active blood thinners found",
      tone: s.bloodThinners.length ? "alert" : "positive",
      rows: thinnerRows(),
      lines: s.bloodThinnerSafety ? ["⚠️ " + s.bloodThinnerSafety.text] : [],
      citations: [],
    };
  }
  const multi = (asksTrop ? 1 : 0) + (asksNtp ? 1 : 0) + (asksEcho ? 1 : 0) + (asksCath ? 1 : 0) >= 2;
  if (multi) {
    if (asksTrop) rows.push(labRow(s.troponin, "Troponin"));
    if (asksNtp) rows.push(labRow(s.ntProbnp, "NT-proBNP"));
    if (asksEcho) rows.push(reportRow(s.echocardiogram));
    if (asksCath) rows.push(reportRow(s.cardiacCath));
    return { headline: "Comparison across requested domains", rows, citations: [] };
  }
  if (asksTrop || asksNtp) {
    const t = asksTrop ? s.troponin : s.ntProbnp;
    const label = asksTrop ? "Troponin" : t.assayLabel;
    if (!t.latest) return { headline: label + ": not documented", tone: "muted", citations: [] };
    const flag = t.latest.flag === "high" ? "HIGH" : t.latest.flag === "low" ? "LOW" : undefined;
    if (t.previous) {
      lines.push(
        (t.trend === "rising" ? "↑ " : t.trend === "falling" ? "↓ " : "") +
          (t.deltaText ?? "") +
          " from prior " +
          t.previous.display +
          (t.intervalText ? " (" + t.intervalText + ")" : ""),
      );
    }
    if (t.latest.referenceText) lines.push("Ref " + t.latest.referenceText);
    return {
      headline: label + " " + t.latest.display,
      flag,
      date: viewDate(t.latest.dateTime),
      qualifier: "LOINC " + t.loinc,
      tone: flag === "HIGH" ? "alert" : "default",
      lines,
      citations: dedupe([...c(t.latest.evidence), ...c(t.previous?.evidence)]),
    };
  }
  if (asksEcho || (asksCath && !asksSurg)) {
    const t = asksEcho ? s.echocardiogram : s.cardiacCath;
    if (!t.evidence.length) return { headline: t.title.replace(/^Last /, "") + ": not documented", tone: "muted", citations: [] };
    return {
      headline: t.headline,
      date: viewDate(t.date),
      qualifier: t.headlineSub,
      lines: t.findings.map((f) => f.text),
      citations: c(t.evidence[0]),
    };
  }
  return {
    headline: s.surgeries.length ? s.surgeries.length + " prior procedure" + (s.surgeries.length === 1 ? "" : "s") : "No prior surgeries documented",
    rows: surgeryRows(),
    citations: [],
  };
}

// ---------------------------------------------------------------------------
// Elderly Fall
// ---------------------------------------------------------------------------

function elderlyFallView(question: string, s: ElderlyFallSnapshot, a: SnapshotAnswer): ProviderAnswerView {
  void a;
  const q = question.toLowerCase();
  const asksThinners = /(blood thinner|anticoag|warfarin|inr|aspirin|bleed|reversal|ct head)/.test(q);
  const asksBeers = /(beers|med|zolpidem|lorazepam|diphen|anticholinergic|benzo|fall risk|lisinopril)/.test(q);
  const asksTherapy = /(pt|ot|physical therapy|occupational therapy|walker|tug|adl|rehab|therapy)/.test(q);
  const asksJoints = /(surg|hip|knee|replacement|tha|tka|prosthe|lateral|joint|cataract)/.test(q);
  const asksSummary = /(fall & beers|summary|workup|overview|snapshot|review)/.test(q);

  const thinnerRows = (): ProviderRow[] => {
    const rows: ProviderRow[] = s.bloodThinners.map((b, i) => ({
      title: (b.name + " " + b.sig).trim(),
      detail: [b.classLabel, i === 0 && !missing(s.inrSummary.value) && !(b.classLabel ?? "").includes(s.inrSummary.value) ? s.inrSummary.value + " (" + s.inrSummary.target + ")" : ""].filter(Boolean).join(" · ") || undefined,
      citations: dedupe([...c(b.evidence), ...(i === 0 && !missing(s.inrSummary.value) ? c(s.inrSummary.evidence) : [])]),
    }));
    if (!rows.length) rows.push({ title: "Blood thinners: none active", citations: [] });
    return rows;
  };
  const beersRows = (): ProviderRow[] =>
    s.medications.length
      ? s.medications.map((m) => ({
          title: m.name,
          detail: m.flagLabel,
          citations: c(m.evidence),
        })).map((r) => ({ ...r, badge: undefined }))
      : [{ title: "Beers Criteria meds: none flagged", citations: [] }];
  const therapyRows = (): ProviderRow[] =>
    s.therapyNotes.length
      ? s.therapyNotes.map((t) => ({ title: t.discipline + ": " + (t.highlights[0] ?? t.title), date: viewDate(t.date), detail: t.highlights.slice(1).join(" · ") || undefined, citations: c(t.evidence) }))
      : [{ title: "PT/OT notes: not documented", citations: [] }];
  const jointRows = (): ProviderRow[] =>
    s.surgeries.length
      ? s.surgeries.map((x) => ({ title: x.name, date: x.date, detail: x.jointTag, citations: c(x.evidence) }))
      : [{ title: "Joint replacements: none documented", citations: [] }];

  const beersHigh = s.medications.filter((m) => m.severity === "high").length;
  const safety = s.bloodThinners.length && s.bloodThinnerSafety.level !== "info" ? ["⚠️ " + s.bloodThinnerSafety.text] : [];

  if (asksSummary) {
    return {
      headline:
        "Fall workup — " +
        (s.bloodThinners.length ? s.bloodThinners.map((b) => b.name.split(" ")[0]).join(" + ") + (!missing(s.inrSummary.value) ? " · " + s.inrSummary.value : "") : "no blood thinners") +
        " · " + beersHigh + " Beers high-risk med" + (beersHigh === 1 ? "" : "s"),
      tone: s.bloodThinnerSafety.level === "critical" || beersHigh ? "alert" : "default",
      rows: [...thinnerRows(), ...beersRows(), ...therapyRows(), ...jointRows()],
      lines: safety,
      citations: [],
    };
  }
  const rows: ProviderRow[] = [];
  const heads: string[] = [];
  if (asksThinners) {
    rows.push(...thinnerRows());
    heads.push(s.bloodThinners.length ? "On " + s.bloodThinners.map((b) => b.name.split(" ")[0]).join(" + ") + (!missing(s.inrSummary.value) ? " · " + s.inrSummary.value : "") : "No active blood thinners");
  }
  if (asksBeers) {
    rows.push(...beersRows());
    heads.push(beersHigh ? beersHigh + " Beers high-risk med" + (beersHigh === 1 ? "" : "s") : s.medications.length ? s.medications.length + " med watch" : "No Beers meds flagged");
  }
  if (asksTherapy) {
    rows.push(...therapyRows());
    heads.push(s.therapyNotes.length ? s.therapyNotes.map((t) => t.discipline).join(" + ") + " notes" : "PT/OT notes not documented");
  }
  if (asksJoints) {
    rows.push(...jointRows());
    heads.push(s.surgeries.length ? s.surgeries.map((x) => x.jointTag).join(" · ") : "No joint replacements documented");
  }
  return {
    headline: heads.join(" · "),
    tone: asksThinners && s.bloodThinnerSafety.level === "critical" ? "alert" : "default",
    rows,
    lines: asksThinners ? safety : [],
    citations: [],
  };
}

// ---------------------------------------------------------------------------
// OB/GYN
// ---------------------------------------------------------------------------

function obgynView(question: string, s: ObgynSnapshot): ProviderAnswerView {
  const q = question.toLowerCase();
  const asksBlood = /(blood type|type and screen|t&s|rh|rhogam|antibody|o-?neg)/.test(q);
  const asksLmp = /(lmp|menstrual|period|cycle|gestation|preg)/.test(q);
  const asksTvus = /(ultrasound|tvus|transvaginal|cyst|ovary|uterus|endomet)/.test(q);
  const asksPap = /(pap|cytology|hpv|cervic|nilm)/.test(q);
  const asksSti = /(sti|std|chlamydia|gonorrhea|hiv|syphilis|rpr|hep b)/.test(q);
  const asksA1c = /\b(a1c|hba1c)\b|glycated/.test(q);
  const asksHgb = /(hemoglobin|hgb|hct|anemia|mcv|cbc|microcytic)/.test(q) && !asksA1c;
  const asksSummary = /(ob\/?gyn summary|summary|workup|overview|snapshot)/.test(q);

  const bloodRow = (): ProviderRow => ({
    title: "Blood Type: " + s.bloodType.aboRh,
    date: viewDate(s.bloodType.date),
    detail: "Antibody screen " + s.bloodType.antibodyScreen + " · LOINC " + s.bloodType.loinc,
    citations: missing(s.bloodType.aboRh) ? [] : c(s.bloodType.evidence),
  });
  const lmpRow = (): ProviderRow => ({
    title: "LMP: " + s.lmp.date,
    detail: [s.lmp.relativeText, s.lmp.cycleNote, s.lmp.gestationalContext].filter(Boolean).join(" · ") || undefined,
    citations: missing(s.lmp.date) ? [] : c(s.lmp.evidence),
  });
  const tvusRow = (): ProviderRow => ({
    title: "TVUS: " + s.tvus.headline + (s.tvus.headlineSub ? " (" + s.tvus.headlineSub + ")" : ""),
    date: viewDate(s.tvus.date),
    detail: s.tvus.findings.map((f) => f.text).join(" · ") || undefined,
    citations: missing(s.tvus.headline) ? [] : c(s.tvus.evidence),
  });
  const papRow = (): ProviderRow => ({
    title: "Pap: " + s.papSmear.cytology,
    date: viewDate(s.papSmear.date),
    detail: [s.papSmear.cytologyDetail, s.papSmear.hpvCoTest, s.papSmear.nextDue].filter(Boolean).join(" · ") || undefined,
    citations: missing(s.papSmear.cytology) ? [] : c(s.papSmear.evidence),
  });
  const stiRow = (): ProviderRow => ({
    title: s.stiPanel.results.length ? "STI panel: " + s.stiPanel.results.map((r) => r.name + " " + r.result).join(", ") : "STI panel: not documented",
    date: viewDate(s.stiPanel.date),
    citations: s.stiPanel.results.length ? c(s.stiPanel.evidence) : [],
  });
  const h = s.hemoglobin;
  const hgbRow = (): ProviderRow => ({
    title: "Hemoglobin: " + h.valueDisplay + (h.flag === "low" ? " ↓ LOW" : h.flag === "high" ? " ↑ HIGH" : ""),
    detail: missing(h.valueDisplay)
      ? undefined
      : [h.referenceText ? "ref " + h.referenceText : "", h.hctDisplay, h.mcvDisplay, h.previousDisplay && h.deltaText ? "prev " + h.previousDisplay + " " + h.intervalText + ", " + h.deltaText : ""].filter(Boolean).join(" · ") || undefined,
    citations: missing(h.valueDisplay) ? [] : dedupe([...c(h.evidence), ...(h.previousDisplay !== "no prior result" ? c(h.previousEvidence) : [])]),
  });
  const rhLine = s.bloodType.rhNegative ? ["⚠️ " + s.bloodType.safetyBanner] : [];

  if (asksSummary) {
    return {
      headline:
        "OB/GYN — " +
        [
          missing(s.bloodType.aboRh) ? "blood type not documented" : s.bloodType.aboRh,
          missing(h.valueDisplay) ? "Hgb not documented" : "Hgb " + h.valueDisplay + (h.flag === "low" ? " ↓" : ""),
        ].join(" · "),
      tone: s.bloodType.rhNegative || h.flag === "low" ? "alert" : "default",
      rows: [bloodRow(), lmpRow(), tvusRow(), papRow(), stiRow(), hgbRow()],
      lines: rhLine,
      citations: [],
    };
  }
  const rows: ProviderRow[] = [];
  let headline = "";
  let date: string | undefined;
  let tone: ProviderAnswerView["tone"] = "default";
  const lines: string[] = [];
  if (asksBlood) {
    rows.push(bloodRow());
    headline = missing(s.bloodType.aboRh) ? "Blood type not documented" : s.bloodType.aboRh;
    if (s.bloodType.rhNegative) tone = "alert";
    lines.push(...rhLine);
  }
  if (asksLmp) {
    rows.push(lmpRow());
    headline ||= missing(s.lmp.date) ? "LMP not documented" : "LMP " + (viewDate(s.lmp.date) ?? s.lmp.date);
  }
  if (asksTvus) {
    rows.push(tvusRow());
    headline ||= missing(s.tvus.headline) ? "Pelvic ultrasound not documented" : s.tvus.headline;
    date ??= viewDate(s.tvus.date);
  }
  if (asksPap) {
    rows.push(papRow());
    headline ||= missing(s.papSmear.cytology) ? "Pap smear not documented" : "Pap " + s.papSmear.cytology;
    date ??= viewDate(s.papSmear.date);
  }
  if (asksSti) {
    rows.push(stiRow());
    headline ||= s.stiPanel.results.length
      ? s.stiPanel.results.some((r) => r.status === "positive") ? "STI panel: positive result" : "STI panel negative"
      : "STI panel not documented";
  }
  if (asksHgb) {
    rows.push(hgbRow());
    headline ||= missing(h.valueDisplay) ? "Hemoglobin not documented" : "Hgb " + h.valueDisplay;
    if (h.flag === "low") tone = "alert";
  }
  return { headline: headline || "OB/GYN details", date, tone, rows, lines, citations: [] };
}

// ---------------------------------------------------------------------------
// Pediatrics
// ---------------------------------------------------------------------------

function pediatricsView(question: string, s: PediatricsSnapshot): ProviderAnswerView {
  const q = question.toLowerCase();
  const asksVax = /(vaccin|immuniz|shot|dtap|mmr|flu|influenza|varicella|pcv|ipv|hep)/.test(q);
  const asksXray = /(x-?ray|imaging|fracture|radius|forearm|chest|cxr|radiol)/.test(q);
  const asksWeightMed = /(weight|kg|dose|dosing|allerg|penicillin|amoxicillin|hives|med|inhaler)/.test(q);
  const asksSummary = /(pediatric summary|summary|workup|overview|snapshot)/.test(q);
  const w = s.weightAllergiesMeds;
  const due = s.vaccinations.pills.filter((p) => p.status === "due");

  const vaxRows = (): ProviderRow[] =>
    s.vaccinations.pills.length
      ? s.vaccinations.pills.map((p) => ({
          title: p.vaccine + (p.status === "due" ? ": Due" : " " + p.series),
          detail: p.status === "due" ? "Due" : "Up to date",
          citations: c(s.vaccinations.evidence),
        }))
      : [{ title: "Vaccinations: not documented", citations: [] }];
  const xrayRows = (): ProviderRow[] =>
    s.xrays.length
      ? s.xrays.map((x) => ({ title: x.title, date: viewDate(x.date), detail: x.impression, citations: c(x.evidence) }))
      : [{ title: "Prior X-rays: none documented", citations: [] }];
  const weightRows = (): ProviderRow[] => [
    { title: w.weightKg ? "Weight " + w.weightKg + " kg (" + w.weightLb + " lb)" : "Weight not documented", date: viewDate(w.weightDate), detail: w.dosingHint, citations: w.weightKg ? c(w.weightEvidence) : [] },
    { title: "Allergy: " + w.allergy.substance + (w.allergy.reaction ? " — " + w.allergy.reaction : ""), detail: w.allergy.warning || undefined, citations: /no known/i.test(w.allergy.substance) ? [] : c(w.allergy.evidence) },
    { title: "Active med: " + w.activeMed.name + (w.activeMed.sig ? " · " + w.activeMed.sig : ""), detail: w.activeMed.indication || undefined, citations: /no active/i.test(w.activeMed.name) ? [] : c(w.activeMed.evidence) },
  ];
  const allergyAlert = !/no known/i.test(w.allergy.substance);

  if (asksSummary) {
    return {
      headline: "Pediatrics — Vaccinations: " + (due.length ? due.map((d) => d.vaccine).join(", ") + " due" : s.vaccinations.pills.length ? "vaccines up to date" : "vaccines not documented") + (w.weightKg ? " · " + w.weightKg + " kg" : "") + (allergyAlert ? " · allergy: " + w.allergy.substance : ""),
      tone: allergyAlert ? "alert" : "default",
      rows: [...vaxRows(), ...xrayRows(), ...weightRows()],
      citations: [],
    };
  }
  const rows: ProviderRow[] = [];
  const heads: string[] = [];
  if (asksVax) {
    rows.push(...vaxRows());
    heads.push(due.length ? due.map((d) => d.vaccine).join(", ") + " due" : s.vaccinations.pills.length ? "Vaccinations up to date" : "Vaccinations not documented");
  }
  if (asksXray) {
    rows.push(...xrayRows());
    heads.push(s.xrays.length ? s.xrays[0]!.title : "No prior X-rays documented");
  }
  if (asksWeightMed) {
    rows.push(...weightRows());
    heads.push((w.weightKg ? w.weightKg + " kg" : "Weight not documented") + (allergyAlert ? " · allergy: " + w.allergy.substance : ""));
  }
  return { headline: heads.join(" · "), tone: asksWeightMed && allergyAlert ? "alert" : "default", rows, citations: [] };
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

export function withChestPainView(question: string, s: ClinicalSnapshot, a: SnapshotAnswer): SnapshotAnswer {
  return isAbstention(a) ? abstentionView(a) : finish(chestPainView(question, s, a), a);
}
export function withElderlyFallView(question: string, s: ElderlyFallSnapshot, a: SnapshotAnswer): SnapshotAnswer {
  return isAbstention(a) ? abstentionView(a) : finish(elderlyFallView(question, s, a), a);
}
export function withObgynView(question: string, s: ObgynSnapshot, a: SnapshotAnswer): SnapshotAnswer {
  return isAbstention(a) ? abstentionView(a) : finish(obgynView(question, s), a);
}
export function withPediatricsView(question: string, s: PediatricsSnapshot, a: SnapshotAnswer): SnapshotAnswer {
  return isAbstention(a) ? abstentionView(a) : finish(pediatricsView(question, s), a);
}
