"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SidebarDuotoneIcon, StatusPill } from "../site-icons";
import {
  CheckGlyph,
  ClinicalProcessingIndicator,
  EmptyState,
  ErrorState,
  InsertNoteAction,
  prefersReducedMotion,
  RollingCounter,
  Skeleton,
  SlidingPillTrack,
  useFlipLayout,
} from "../motion-primitives";
import { SafetyPanelStrip } from "./safety-panel";
import { TransferPipeline } from "./transfer-pipeline";
import { DEFAULT_FLOW, useInViewOnce, type FlowResource } from "../transfer-flow";
import { TourChecking, TourConflictLink, TourReplay, TourSources, TourSteps, tourConflict, useTour } from "./tour";
import { KpiRow, PageStack, ResourceMeter, useAutoVerify, type Kpi, type ResourceSegment } from "./workspace-parts";
import type { QuickAction } from "@/lib/clinical-ai";
import type { PatientClinicalContext, ClinicalSourceItem } from "@/lib/clinical-chart";
import type {
  ClinicalSnapshot,
  SnapshotEvidence,
  SpecialtySnapshotId,
} from "@/lib/clinical-snapshot";
import type {
  ElderlyFallSnapshot,
  ObgynSnapshot,
  PediatricsSnapshot,
} from "@/lib/clinical-specialties";
import type { LiveSpecialtySuite } from "@/lib/clinical-snapshot-live";
import { createSseParser } from "@/lib/clinical-stream";
import type { ProviderAnswerView, ProviderCitation } from "@/lib/clinical-suggested";
import type { SafetyPanelSeed } from "@/lib/safety-panel/load";
import { matchWorkspaceContext, workspaceSafetyPanel } from "@/lib/safety-panel/specialty";
import type { SafetyPanelView } from "@/lib/safety-panel/fhir-adapter";
import { formatDisplayName, formatDisplayNamesInText } from "@/lib/display-name";

type ProvenanceKind = "deterministic" | "model";

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  view?: ProviderAnswerView;
  citations?: ProviderCitation[];
  provenanceKind?: ProvenanceKind;
  providerLabel?: string;
  streaming?: boolean;
  retry?: { question: string; action: QuickAction };
};

type SidebarChatPayload = {
  answer?: string;
  citations?: ProviderCitation[];
  view?: ProviderAnswerView;
  provider?: { label: string; kind?: string; model?: string };
  route?: string;
  source?: string;
  safetyPanel?: { aiUsed?: boolean; identityWarning?: string | null };
  identityWarning?: string | null;
  error?: string;
};

type PromptChip = {
  label: string;
  question: string;
  action: QuickAction;
};

const SPECIALTY_TABS: { id: SpecialtySnapshotId; label: string }[] = [
  { id: "chest-pain", label: "Chest Pain · Epic ↔ Cerner" },
  { id: "obgyn", label: "OB/GYN" },
  { id: "pediatrics", label: "Pediatrics" },
  { id: "elderly-fall", label: "Elderly Fall" },
];

const CURATED_PROMPTS: Record<SpecialtySnapshotId, PromptChip[]> = {
  "chest-pain": [
    {
      label: "30-sec chart brief",
      question: "Give a 30-second chest pain chart brief: troponin, NT-proBNP, blood thinners, and key cardiac findings.",
      action: "chest_pain_workup",
    },
    {
      label: "NT-proBNP & cardiac workup",
      question: "What is the latest NT-proBNP (LOINC 33762-6) and cardiac workup?",
      action: "free_text",
    },
    {
      label: "Code status & allergies",
      question: "What is the patient's code status and severe allergies?",
      action: "allergies",
    },
    {
      label: "Medication conflicts",
      question: "Are there any medication conflicts across EHRs?",
      action: "conflicts",
    },
    {
      label: "Prior echo report?",
      question: "Is there a prior echocardiogram report and EF in this chart?",
      action: "free_text",
    },
  ],
  obgyn: [
    {
      label: "OB/GYN summary",
      question: "Summarize blood type & Rh, LMP, ultrasound, Pap, STI panel, and hemoglobin.",
      action: "obgyn_summary",
    },
    {
      label: "Blood type & Rh?",
      question: "What is the patient's blood type, Rh status, and antibody screen?",
      action: "free_text",
    },
    {
      label: "Code status & allergies",
      question: "What is the patient's code status and documented allergies?",
      action: "allergies",
    },
    {
      label: "LMP & hemoglobin?",
      question: "What is the LMP and latest hemoglobin trend?",
      action: "free_text",
    },
  ],
  pediatrics: [
    {
      label: "Pediatric summary",
      question: "Summarize vaccinations, weight, allergies, active medications, and prior X-rays.",
      action: "pediatric_summary",
    },
    {
      label: "Vaccines due?",
      question: "Which vaccinations are up to date or due?",
      action: "free_text",
    },
    {
      label: "Code status & allergies",
      question: "What is the patient's code status and documented allergies?",
      action: "allergies",
    },
    {
      label: "Prior X-rays?",
      question: "Are there any prior pediatric X-rays in the chart?",
      action: "free_text",
    },
  ],
  "elderly-fall": [
    {
      label: "Fall & Beers review",
      question: "Summarize blood thinners, Beers Criteria medications, PT/OT notes, and joint replacements.",
      action: "elderly_fall_workup",
    },
    {
      label: "On blood thinners?",
      question: "Is this patient on blood thinners and what is the latest INR?",
      action: "free_text",
    },
    {
      label: "Code status & allergies",
      question: "What is the patient's code status and documented allergies?",
      action: "allergies",
    },
    {
      label: "Medication conflicts",
      question: "Are there any medication conflicts or high-risk Beers meds?",
      action: "conflicts",
    },
  ],
};

type MetricTile = {
  id: string;
  label: string;
  code: string;
  value: string;
  sub: string;
  citeLabel?: string;
  evidenceId?: string;
};

function buildMetricTiles(
  specialty: SpecialtySnapshotId,
  suite: LiveSpecialtySuite,
): MetricTile[] {
  if (specialty === "chest-pain") {
    const s: ClinicalSnapshot = suite["chest-pain"].snapshot;
    return [
      {
        id: "nt-probnp",
        label: "NT-proBNP",
        code: "LOINC " + s.ntProbnp.loinc,
        value: s.ntProbnp.latest ? s.ntProbnp.latest.display : "Not documented",
        sub: s.ntProbnp.latest
          ? `${s.ntProbnp.latest.dateTime.slice(0, 10)} · ${s.ntProbnp.deltaText ?? s.ntProbnp.assayLabel}`
          : "No NT-proBNP on file",
        citeLabel: s.ntProbnp.latest?.evidence.citationLabel,
        evidenceId: s.ntProbnp.latest?.evidence.id,
      },
      {
        id: "troponin",
        label: "Troponin",
        code: "LOINC " + s.troponin.loinc,
        value: s.troponin.latest ? s.troponin.latest.display : "Not documented",
        sub: s.troponin.latest
          ? `${s.troponin.latest.dateTime.slice(0, 10)} · ${s.troponin.trendLabel ?? s.troponin.assayLabel}`
          : "Abstains cleanly when absent",
        citeLabel: s.troponin.latest?.evidence.citationLabel,
        evidenceId: s.troponin.latest?.evidence.id,
      },
      {
        id: "anticoag",
        label: "Blood Thinners",
        code: "RxNorm",
        value:
          s.bloodThinners.length > 0
            ? s.bloodThinners.map((b) => b.name).slice(0, 2).join(", ")
            : "None documented",
        sub:
          s.bloodThinnerSafety?.text ??
          (s.bloodThinners[0]?.sig ?? "No active anticoagulant on FHIR list"),
        citeLabel: s.bloodThinners[0]?.evidence.citationLabel,
        evidenceId: s.bloodThinners[0]?.evidence.id,
      },
      {
        id: "echo",
        label: "Echocardiogram",
        code: "DiagnosticReport",
        value: s.echocardiogram.headline,
        sub: s.echocardiogram.date
          ? `${s.echocardiogram.date} · ${s.echocardiogram.findings[0]?.text ?? "See report"}`
          : "No prior echo in chart — model abstains",
        citeLabel: s.echocardiogram.evidence[0]?.citationLabel,
        evidenceId: s.echocardiogram.evidence[0]?.id,
      },
    ];
  }

  if (specialty === "obgyn") {
    const s: ObgynSnapshot = suite.obgyn.snapshot;
    return [
      {
        id: "blood-type",
        label: "Blood Type & Rh",
        code: "LOINC " + s.bloodType.loinc,
        value: s.bloodType.aboRh,
        sub: `${s.bloodType.antibodyScreen} · ${s.bloodType.date}`,
        citeLabel: s.bloodType.evidence.citationLabel,
        evidenceId: s.bloodType.evidence.id,
      },
      {
        id: "hgb",
        label: s.hemoglobin.title,
        code: "LOINC " + s.hemoglobin.loinc,
        value: s.hemoglobin.valueDisplay,
        sub: `${s.hemoglobin.deltaText || s.hemoglobin.referenceText}`,
        citeLabel: s.hemoglobin.evidence.citationLabel,
        evidenceId: s.hemoglobin.evidence.id,
      },
      {
        id: "lmp",
        label: "LMP & Context",
        code: "LOINC " + s.lmp.loinc,
        value: s.lmp.date,
        sub: s.lmp.gestationalContext || s.lmp.cycleNote,
        citeLabel: s.lmp.evidence.citationLabel,
        evidenceId: s.lmp.evidence.id,
      },
      {
        id: "tvus",
        label: "Ultrasound & Screening",
        code: "FHIR Report",
        value: s.tvus.headline,
        sub: `Pap: ${s.papSmear.cytology} · HPV: ${s.papSmear.hpvCoTest}`,
        citeLabel: s.tvus.evidence.citationLabel,
        evidenceId: s.tvus.evidence.id,
      },
    ];
  }

  if (specialty === "pediatrics") {
    const s: PediatricsSnapshot = suite.pediatrics.snapshot;
    return [
      {
        id: "weight",
        label: "Weight & Dosing",
        code: "LOINC 29463-7",
        value: `${s.weightAllergiesMeds.weightKg} kg (${s.weightAllergiesMeds.weightLb} lb)`,
        sub: `${s.weightAllergiesMeds.weightDate} · ${s.weightAllergiesMeds.dosingHint}`,
        citeLabel: s.weightAllergiesMeds.weightEvidence.citationLabel,
        evidenceId: s.weightAllergiesMeds.weightEvidence.id,
      },
      {
        id: "vaccines",
        label: "Immunizations",
        code: "FHIR Immunization",
        value: s.vaccinations.summary,
        sub: s.vaccinations.registryLabel,
        citeLabel: s.vaccinations.evidence.citationLabel,
        evidenceId: s.vaccinations.evidence.id,
      },
      {
        id: "allergy",
        label: "Allergy Guard",
        code: "AllergyIntolerance",
        value: s.weightAllergiesMeds.allergy.substance,
        sub: `${s.weightAllergiesMeds.allergy.reaction} · ${s.weightAllergiesMeds.allergy.warning}`,
        citeLabel: s.weightAllergiesMeds.allergy.evidence.citationLabel,
        evidenceId: s.weightAllergiesMeds.allergy.evidence.id,
      },
      {
        id: "active-med",
        label: "Active Medication",
        code: "MedicationRequest",
        value: s.weightAllergiesMeds.activeMed.name,
        sub: `${s.weightAllergiesMeds.activeMed.sig} · ${s.weightAllergiesMeds.activeMed.indication}`,
        citeLabel: s.weightAllergiesMeds.activeMed.evidence.citationLabel,
        evidenceId: s.weightAllergiesMeds.activeMed.evidence.id,
      },
    ];
  }

  const s: ElderlyFallSnapshot = suite["elderly-fall"].snapshot;
  return [
    {
      id: "inr",
      label: "Coagulation / INR",
      code: "LOINC " + s.inrSummary.loinc,
      value: s.inrSummary.value,
      sub: `Target ${s.inrSummary.target} · ${s.inrSummary.date}`,
      citeLabel: s.inrSummary.evidence.citationLabel,
      evidenceId: s.inrSummary.evidence.id,
    },
    {
      id: "thinners",
      label: "Anticoagulation",
      code: "RxNorm",
      value: s.bloodThinners[0]?.name ?? "None documented",
      sub: s.bloodThinnerSafety.text,
      citeLabel: s.bloodThinners[0]?.evidence.citationLabel,
      evidenceId: s.bloodThinners[0]?.evidence.id,
    },
    {
      id: "beers",
      label: "Beers Criteria Risk",
      code: "MedicationRequest",
      value: `${s.medications.filter((m) => m.beersCriteria).length} high-risk meds`,
      sub: s.medications[0] ? `${s.medications[0].name} — ${s.medications[0].flagLabel}` : "None",
      citeLabel: s.medications[0]?.evidence.citationLabel,
      evidenceId: s.medications[0]?.evidence.id,
    },
    {
      id: "surgery",
      label: "Prior Joint Surgery",
      code: "FHIR Procedure",
      value: s.surgeries[0]?.name ?? "None documented",
      sub: s.surgeries[0] ? `${s.surgeries[0].laterality} · ${s.surgeries[0].date}` : "No prosthetic history",
      citeLabel: s.surgeries[0]?.evidence.citationLabel,
      evidenceId: s.surgeries[0]?.evidence.id,
    },
  ];
}


const QUERY_MS = "2.7";
/** Topics the safety rules keep out of unprompted views (INR, kidney, implants, pregnancy, blood type). */
const GATED = /\b(inr|prothrombin|creatinine|egfr|gfr|kidney|renal|implant|pacemaker|prosthe|arthroplasty|pregnan|gestation|hcg|blood (type|group)|abo|rh)\b/i;

type Loaded = LiveSpecialtySuite[SpecialtySnapshotId];

function resourceTotal(l: Loaded): number {
  const n = Object.values(l.resourceCounts).reduce((acc, c) => acc + c, 0);
  return n > 0 ? n : l.snapshot.evidence.length;
}

function countsOf(l: Loaded): Record<string, number> {
  if (Object.keys(l.resourceCounts).length > 0) return l.resourceCounts;
  const out: Record<string, number> = {};
  for (const e of l.snapshot.evidence) {
    const t = e.provenance.kind === "fhir" ? e.provenance.resourceType : "DocumentReference";
    out[t] = (out[t] ?? 0) + 1;
  }
  return out;
}

function buildSegments(l: Loaded, ctx: PatientClinicalContext | null, panel: SafetyPanelView | null): ResourceSegment[] {
  const c = countsOf(l);
  const sum = (...types: string[]) => types.reduce((n, t) => n + (c[t] ?? 0), 0);
  const items = (cat: ClinicalSourceItem["category"]) =>
    (ctx?.items ?? [])
      .filter((i) => i.category === cat && !GATED.test(i.title))
      .slice(0, 3)
      .map((i) => ({ title: i.title, detail: [i.valueText, i.date?.slice(0, 10)].filter(Boolean).join(" · "), citeId: i.id }));
  const evidence = (types: string[]) =>
    l.snapshot.evidence
      .filter((e) => e.provenance.kind === "fhir" && types.includes(e.provenance.resourceType) && !GATED.test(e.citationLabel))
      .slice(0, 3)
      .map((e) => ({ title: e.citationLabel, detail: e.sourceEhr, citeId: e.id }));
  const pick = (cat: ClinicalSourceItem["category"], types: string[]) => {
    const rows = items(cat);
    return rows.length > 0 ? rows : evidence(types);
  };
  const meds = (panel?.medications.list ?? []).slice(0, 3).map((f) => ({ title: f.text, detail: f.date, citeId: "panel:" + f.source }));
  const allergies = (panel?.allergies.facts ?? []).slice(0, 3).map((f) => ({ title: f.text, detail: f.date, citeId: "panel:" + f.source }));
  return [
    { id: "labs", label: "Labs", count: sum("Observation", "DiagnosticReport"), rows: pick("lab", ["Observation", "DiagnosticReport"]) },
    { id: "meds", label: "Meds", count: sum("MedicationRequest", "MedicationStatement", "Medication"), rows: meds.length ? meds : pick("medication", ["MedicationRequest"]) },
    { id: "allergies", label: "Allergies", count: Math.max(sum("AllergyIntolerance"), panel?.allergies.facts.length ?? 0), rows: allergies },
    { id: "notes", label: "Notes", count: sum("DocumentReference"), rows: pick("document", ["DocumentReference"]) },
    { id: "quarantined", label: "Quarantined", count: 1, rows: [{ title: "Referral fax page 4", detail: "DOB 1961-03-22 · MRN 849298" }] },
  ];
}

function labSeries(ctx: PatientClinicalContext | null, label: string): number[] {
  const key = label.toLowerCase().split(/[\s&]/)[0] ?? "";
  const series = (ctx?.items ?? [])
    .filter((i) => i.category === "lab" && key && i.title.toLowerCase().includes(key))
    .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""))
    .map((i) => Number.parseFloat((i.valueText ?? "").replace(/,/g, "")))
    .filter((n) => Number.isFinite(n) && n > 0);
  return series.slice(-6);
}

function splitValue(v: string): { value: string; unit?: string } | null {
  const m = /^(\d[\d,.]*)(?:\s+(.+))?$/.exec(v.trim());
  return m?.[1] ? { value: m[1], unit: m[2] } : null;
}

function MetricValue({ value }: { value: string }) {
  const parts = splitValue(value);
  if (!parts) return <span className="wk-metric-value">{value}</span>;
  return (
    <span className="wk-metric-value">
      <RollingCounter value={parts.value} />
      {parts.unit && <span className="wk-kpi-unit">{parts.unit}</span>}
    </span>
  );
}

function snapshotContext(l: Loaded): PatientClinicalContext {
  const p = l.snapshot.patient;
  return {
    patientId: "snapshot-" + l.specialty,
    displayName: p.name,
    mrn: p.mrn,
    birthDate: null,
    gender: p.sex === "F" ? "female" : p.sex === "M" ? "male" : null,
    sourceSystem: l.dataSource,
    targetLabel: "Oracle Health (Cerner)",
    items: [],
  };
}

const RXNORM: [RegExp, string][] = [
  [/carvedilol 25 mg/i, "200033"],
  [/lisinopril 20 mg/i, "314077"],
  [/lisinopril 10 mg/i, "314076"],
  [/losartan potassium 50 mg/i, "979492"],
  [/metoprolol succinate 25 mg/i, "866427"],
  [/atorvastatin 20 mg/i, "617310"],
  [/furosemide 40 mg/i, "313988"],
  [/aspirin 81 mg/i, "243670"],
];

function SafetyTiles({ panel }: { panel: SafetyPanelView }) {
  const conflicts = panel.medications.conflicts;
  const allergies = panel.allergies.facts;
  return (
    <div className="wk-safety" role="group" aria-label="Safety overview">
      <div className="wk-tile" data-flip="safe-code">
        <span className="wk-label">Code status</span>
        <span className="wk-metric-value">{panel.codeStatus.facts[0]?.text ?? "Not documented"}</span>
        <span className="wk-label">{panel.codeStatus.facts[0]?.date || "FHIR Goal"}</span>
      </div>
      <div className="wk-tile" data-flip="safe-allergy">
        <span className="wk-label">Allergies</span>
        <span className="wk-metric-value">{allergies[0]?.text ?? "None documented"}</span>
        <span className="wk-label">
          {allergies.length > 1 ? "+" + (allergies.length - 1) + " more · " : ""}
          {allergies[0]?.date || "AllergyIntolerance"}
        </span>
      </div>
      <div className="wk-tile" data-flip="safe-gate">
        <span className="wk-label">Identity gate</span>
        <span className="wk-metric-value"><RollingCounter value="5/6" /> pages</span>
        <span>
          <StatusPill tone="blocked">Page 4 Blocked</StatusPill>
        </span>
      </div>
      <div className="wk-tile wk-tile-wide" data-flip="safe-meds" data-testid="overview-conflicts">
        <div className="wk-between">
          <span className="wk-label">Med conflicts</span>
          {conflicts.length > 0 && (
            <StatusPill tone="blocked"><RollingCounter value={String(conflicts.length)} /> Conflict</StatusPill>
          )}
        </div>
        {conflicts.length === 0 ? (
          <EmptyState
            testId="no-conflicts"
            title="No conflicts found"
            detail={"Checked " + panel.medications.list.length + " listed medications against the safety rules."}
          />
        ) : (
          <ul className="wk-list">
            {conflicts.map((c, i) => (
              <li key={c.drug + i} className="wk-list-row">
                <span className="wk-list-title">{c.drug}</span>
                <span className="wk-label">
                  {c.current ? c.current.text : "not on newest list"}
                  {c.others.length > 0 && " ↔ " + c.others.map((o) => o.text).join(" ↔ ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function DemoWorkspace({
  liveSuite: initialSuite,
  patients,
  safetyPanels,
  mode = "demo",
}: {
  liveSuite: LiveSpecialtySuite;
  patients: PatientClinicalContext[];
  safetyPanels: Record<string, SafetyPanelSeed>;
  initialProviderLabel: string;
  mode?: "demo" | "sidebar";
}) {
  const [liveSuite, setLiveSuite] = useState(initialSuite);
  const [activeSpecialty, setActiveSpecialty] = useState<SpecialtySnapshotId>("chest-pain");
  const [identityQuarantined, setIdentityQuarantined] = useState<boolean>(true);
  const [activeEvidenceId, setActiveEvidenceId] = useState<string | null>(null);
  const [inputText, setInputText] = useState("");
  const [activePrompt, setActivePrompt] = useState<string | null>(null);
  const [chatIdentityWarning, setChatIdentityWarning] = useState<string | null>(null);
  const [chatBusy, setChatBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const [pagesVerified, setPagesVerified] = useState(false);
  const [note, setNote] = useState<string[]>([]);
  const [pane, setPane] = useState<"chat" | "note">("chat");
  const [litTile, setLitTile] = useState<number | null>(null);
  const [autoInsert, setAutoInsert] = useState(false);
  const answerRef = useRef<ChatMessage | null>(null);
  const msgSeqRef = useRef(1);
  const chartRef = useRef<SpecialtySnapshotId>("chest-pain");
  const provRef = useRef<HTMLDivElement | null>(null);
  const flipRef = useFlipLayout<HTMLDivElement>(activeSpecialty);
  const pagesRef = useAutoVerify(() => setPagesVerified(true), activeSpecialty);

  const loaded = liveSuite[activeSpecialty];
  const snapshot = loaded.snapshot;

  const chartContext = useMemo(() => matchWorkspaceContext(patients, loaded.patient), [patients, loaded.patient]);
  const context = useMemo(() => chartContext ?? snapshotContext(loaded), [chartContext, loaded]);

  const pinned = useMemo(
    () =>
      workspaceSafetyPanel({
        live: loaded.live,
        seed: chartContext ? safetyPanels[chartContext.patientId] : undefined,
        snapshot,
      }),
    [loaded.live, chartContext, safetyPanels, snapshot],
  );

  const safetyPanel = useMemo<SafetyPanelView>(() => {
    const base = pinned.panel;
    if (base.identityWarning !== null) return base;
    if (chatIdentityWarning !== null) return { ...base, identityWarning: chatIdentityWarning };
    if (identityQuarantined) {
      return {
        ...base,
        identityWarning: "Referral fax page 4 (DOB 1961-03-22 · MRN 849298) did not match " + formatDisplayName(snapshot.patient.name) + " and was quarantined before model context.",
      };
    }
    return base;
  }, [pinned.panel, snapshot.patient.name, identityQuarantined, chatIdentityWarning]);

  const evidenceMap = useMemo(() => {
    const map = new Map<string, SnapshotEvidence>();
    for (const e of snapshot.evidence) map.set(e.id, e);
    return map;
  }, [snapshot.evidence]);

  const contextItemMap = useMemo(() => {
    const map = new Map<string, ClinicalSourceItem>();
    for (const item of context.items) map.set(item.id, item);
    for (const item of context.destinationItems ?? []) map.set(item.id, item);
    return map;
  }, [context]);

  const panelFacts = useMemo(() => {
    const p = pinned.panel;
    const facts = [
      ...p.codeStatus.facts,
      ...p.allergies.facts,
      ...p.medications.list,
      ...p.medications.conflicts.flatMap((c) => [...(c.current ? [c.current] : []), ...c.others]),
    ];
    return new Map(facts.map((f) => ["panel:" + f.source, f]));
  }, [pinned.panel]);

  const metricTiles = useMemo(() => buildMetricTiles(activeSpecialty, liveSuite), [activeSpecialty, liveSuite]);
  const totalResources = resourceTotal(loaded);
  const segments = useMemo(() => buildSegments(loaded, chartContext, pinned.panel), [loaded, chartContext, pinned.panel]);

  const lead = metricTiles.find((t) => splitValue(t.value)) ?? metricTiles[0]!;
  const leadParts = splitValue(lead.value);
  const counts = Object.values(countsOf(loaded)).sort((a, b) => a - b).map(Math.sqrt);
  const leadSeries = labSeries(chartContext, lead.label);
  const kpis: Kpi[] = [
    {
      id: "lead",
      label: lead.label,
      value: leadParts?.value ?? lead.value,
      unit: leadParts?.unit,
      chip: lead.code,
      tone: "neutral",
      meter: leadSeries.length > 1
        ? { kind: "bars", levels: leadSeries }
        : { kind: "dots", filled: metricTiles.filter((t) => t.evidenceId).length, total: metricTiles.length },
      note: lead.sub,
    },
    {
      id: "pages",
      label: "Referral pages verified",
      value: "5/6",
      chip: "Page 4 blocked",
      tone: "blocked",
      meter: { kind: "dots", filled: 5, total: 6, blocked: 3 },
    },
    {
      id: "fhir",
      label: "FHIR resources",
      value: String(totalResources),
      chip: loaded.live ? "Live R4" : "Synthetic",
      tone: loaded.live ? "verified" : "caution",
      meter: { kind: "bars", levels: counts },
      note: loaded.dataSource,
    },
    {
      id: "query",
      label: "Query time",
      value: QUERY_MS,
      unit: "ms",
      chip: "p50 warm",
      tone: "verified",
      meter: { kind: "dots", filled: 4, total: 4 },
      note: "Pre-indexed p50 answer retrieval",
    },
  ];

  const biomarkerLabel =
    activeSpecialty === "chest-pain"
      ? "NT-proBNP 33762-6 (" + (liveSuite["chest-pain"].snapshot.ntProbnp.latest?.display ?? "verified") + ")"
      : activeSpecialty === "obgyn"
        ? "Hemoglobin & ABO/Rh (" + liveSuite.obgyn.snapshot.bloodType.aboRh + ")"
        : activeSpecialty === "pediatrics"
          ? "Weight " + liveSuite.pediatrics.snapshot.weightAllergiesMeds.weightKg + " kg & Immunizations"
          : "INR " + liveSuite["elderly-fall"].snapshot.inrSummary.value + " & Beers review";

  function handleSwitchSpecialty(next: SpecialtySnapshotId) {
    if (next === activeSpecialty) return;
    chartRef.current = next;
    setActiveSpecialty(next);
    setActiveEvidenceId(null);
    setActivePrompt(null);
    setChatIdentityWarning(null);
    setChatBusy(false);
    setMessages([]);
    setNote([]);
    setPane("chat");
    setInputText("");
    setPagesVerified(false);
    setRefreshError(false);
  }

  function openCitation(itemId: string) {
    setActiveEvidenceId(itemId);
    window.setTimeout(() => {
      provRef.current?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "nearest" });
    }, 30);
  }

  async function refreshSnapshot() {
    const target = activeSpecialty;
    setRefreshing(true);
    setRefreshError(false);
    try {
      const q = new URLSearchParams({ specialty: target });
      if (loaded.patient?.key) q.set("patient", loaded.patient.key);
      const res = await fetch("/api/clinical-snapshot?" + q.toString());
      if (!res.ok) throw new Error("refresh failed");
      const json = (await res.json()) as { snapshots: Record<string, Omit<Loaded, "specialty">> };
      const fresh = json.snapshots[target];
      if (!fresh) throw new Error("missing snapshot");
      setLiveSuite((prev) => ({ ...prev, [target]: { ...fresh, specialty: target } }));
    } catch {
      if (chartRef.current === target) setRefreshError(true);
    } finally {
      setRefreshing(false);
    }
  }

  const sendQuestion = useCallback(
    async (question: string, action: QuickAction = "free_text", isRetry = false, tour = false) => {
      const trimmed = question.trim();
      if (!trimmed) return;
      const chart = activeSpecialty;
      const userId = "u-" + msgSeqRef.current++;
      const streamId = "s-" + msgSeqRef.current++;
      const update = (fn: (prev: ChatMessage[]) => ChatMessage[]) => {
        if (chartRef.current === chart) setMessages(fn);
      };
      const fail = (text: string) =>
        update((prev) => [
          ...prev.filter((m) => m.id !== streamId),
          { id: "err-" + msgSeqRef.current++, role: "assistant", text, retry: { question: trimmed, action } },
        ]);

      setMessages((prev) => {
        const kept = prev.filter((m) => !m.retry);
        return isRetry ? kept : [...kept, { id: userId, role: "user", text: trimmed }];
      });
      setInputText("");
      setChatBusy(true);
      const startedAt = Date.now();

      try {
        const res = await fetch("/api/sidebar-chat", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify({
            question: trimmed,
            action,
            context,
            snapshot: chart,
            liveSnapshot: true,
            safetyPanelSource: pinned.source,
            ...(loaded.patient?.name ? { snapshotPatient: loaded.patient.name } : {}),
            stream: true,
            ...(tour ? { mode: "fhir" } : {}),
          }),
        });

        const isSse = (res.headers.get("content-type") ?? "").includes("text/event-stream");
        let data: SidebarChatPayload;

        if (res.ok && isSse && res.body) {
          let streamed = "";
          let finalData: SidebarChatPayload | null = null;
          let streamError: string | null = null;
          const parser = createSseParser((event, payload) => {
            const p = payload as SidebarChatPayload & { text?: string };
            if (event === "delta" && typeof p.text === "string") {
              streamed += p.text;
              update((prev) => {
                const msg: ChatMessage = { id: streamId, role: "assistant", text: streamed, streaming: true };
                return prev.some((m) => m.id === streamId) ? prev.map((m) => (m.id === streamId ? msg : m)) : [...prev, msg];
              });
            } else if (event === "done") {
              finalData = p;
            } else if (event === "error") {
              streamError = p.error ?? "Stream error";
            }
          });
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            parser.push(decoder.decode(value, { stream: true }));
          }
          parser.end();
          update((prev) => prev.filter((m) => m.id !== streamId));
          data = finalData ?? { error: streamError ?? "Unable to answer right now." };
        } else {
          data = (await res.json().catch(() => ({}))) as SidebarChatPayload;
          if (!res.ok) data = { error: data.error ?? "The sidebar service returned " + res.status + "." };
        }

        if (!data.answer) {
          fail(data.error ?? "Unable to answer right now.");
          return;
        }

        const isDeterministic =
          data.safetyPanel?.aiUsed === false ||
          data.route === "fhir-deterministic" ||
          data.source === "deterministic-safety-panel";

        const elapsed = Date.now() - startedAt;
        if (!prefersReducedMotion() && elapsed < 320) {
          await new Promise((r) => window.setTimeout(r, 320 - elapsed));
        }
        if (chartRef.current !== chart) return;

        const warning = data.safetyPanel?.identityWarning ?? data.identityWarning ?? null;
        if (warning !== null) setChatIdentityWarning(warning);

        const answer = data;
        update((prev) => [
          ...prev,
          {
            id: "a-" + msgSeqRef.current++,
            role: "assistant",
            text: answer.answer!,
            view: answer.view,
            citations: answer.citations ?? [],
            provenanceKind: isDeterministic ? "deterministic" : "model",
            providerLabel: answer.provider?.label,
          },
        ]);
      } catch {
        fail("Check the connection and try again. The safety panel above is unaffected.");
      } finally {
        if (chartRef.current === chart) setChatBusy(false);
      }
    },
    [activeSpecialty, context, pinned.source, loaded.patient?.name],
  );

  const tourPrompt = CURATED_PROMPTS[activeSpecialty][activeSpecialty === "chest-pain" ? 1 : 0]!;
  const tour = useTour({
    question: tourPrompt.question,
    reset: () => {
      setPane("chat");
      setMessages([]);
      setInputText("");
      setNote([]);
      setAutoInsert(false);
      setLitTile(null);
      setActivePrompt(tourPrompt.label);
      answerRef.current = null;
    },
    type: setInputText,
    ask: () => sendQuestion(tourPrompt.question, tourPrompt.action, false, true),
    citations: () => {
      const a = answerRef.current;
      const ids = [...(a?.citations ?? []), ...(a?.view?.rows ?? []).flatMap((r) => r.citations ?? [])].map((c) => c.itemId);
      const hits = [...new Set(ids.map((id) => metricTiles.findIndex((t) => t.evidenceId === id)).filter((i) => i >= 0))];
      const order = [...hits, ...metricTiles.map((_, i) => i).filter((i) => !hits.includes(i))];
      return order.slice(0, 3).map(String);
    },
    highlight: (id) => setLitTile(id === null ? null : Number(id)),
    insert: () => setAutoInsert(true),
    openNote: () => setPane("note"),
  });
  const { play: playTour, stop: stopTour } = tour;
  const tourRef = useInViewOnce<HTMLElement>(() => void playTour(), true, 0.05);
  const touredChart = useRef(activeSpecialty);
  useEffect(() => {
    if (touredChart.current === activeSpecialty) return;
    touredChart.current = activeSpecialty;
    void playTour();
  }, [activeSpecialty, playTour]);
  const interrupt = () => {
    if (!tour.active) return;
    stopTour();
    setLitTile(null);
  };
  const tourSources = metricTiles.slice(0, 4).map((t) => ({ id: t.id, label: t.label + " · " + t.code }));

  const activeEvidence = activeEvidenceId ? (evidenceMap.get(activeEvidenceId) ?? null) : null;
  const activeContextItem = activeEvidenceId ? (contextItemMap.get(activeEvidenceId) ?? null) : null;
  const activeFact = activeEvidenceId ? (panelFacts.get(activeEvidenceId) ?? null) : null;

  const prompts = CURATED_PROMPTS[activeSpecialty];
  const selectedPrompt = activePrompt ?? prompts[0]?.label ?? "";
  const lastAnswer = [...messages].reverse().find((m) => m.provenanceKind);
  useEffect(() => {
    answerRef.current = lastAnswer ?? null;
  }, [lastAnswer]);

  const citeButton = (c: ProviderCitation) => (
    <button key={c.itemId} type="button" className="wk-cite ws-cite" onClick={() => openCitation(c.itemId)}>
      {formatDisplayNamesInText(c.label)}
    </button>
  );

  const provenance = (activeEvidence || activeContextItem || activeFact) && (
    <div className="wk-tile ws-prov" ref={provRef} data-testid="provenance-drawer">
      <div className="wk-between">
        <span className="wk-list-title">
          Source · {formatDisplayNamesInText(activeEvidence?.citationLabel ?? activeContextItem?.citationLabel ?? activeFact?.text)}
        </span>
        <button type="button" className="sp-toggle" onClick={() => setActiveEvidenceId(null)}>
          Close
        </button>
      </div>
      <pre className="ws-prov-pre" tabIndex={0} aria-label="Source record">
        {formatDisplayNamesInText(activeEvidence
          ? activeEvidence.provenance.kind === "fhir"
            ? "Source EHR: " + activeEvidence.sourceEhr + "\nResource: " + activeEvidence.provenance.resourceType + "/" + activeEvidence.provenance.fhirId + "\nPath: " + activeEvidence.provenance.sourcePath + "\n\n" + activeEvidence.provenance.snippet
            : "Source: " + activeEvidence.sourceEhr + "\nFile: " + activeEvidence.provenance.filename + " (Page " + activeEvidence.provenance.page + ", Lines " + activeEvidence.provenance.lineStart + "-" + activeEvidence.provenance.lineEnd + ")\n\n" + activeEvidence.provenance.snippet
          : activeContextItem
            ? "Title: " + activeContextItem.title + "\nCategory: " + activeContextItem.category + "\n\n" + activeContextItem.provenance.snippet
            : activeFact
              ? "Safety panel record: " + activeFact.source + (activeFact.date ? "\nDate: " + activeFact.date : "") + "\n\n" + activeFact.text
              : "")}
      </pre>
    </div>
  );

  const flowResources: FlowResource[] = DEFAULT_FLOW.map((r) => {
    if (r.id === "patient") return { ...r, value: formatDisplayName(snapshot.patient.name) + " · MRN " + snapshot.patient.mrn };
    if (r.id === "obs") {
      const t = metricTiles.find((m) => m.code.includes("33762-6")) ?? lead;
      return { ...r, value: t.label + " " + t.value, code: t.code };
    }
    if (r.id === "med") {
      for (const i of context.items) {
        if (i.category !== "medication") continue;
        const rx = /rxnorm[^0-9]{0,80}?(\d{3,8})/i.exec(i.provenance.snippet)?.[1];
        if (rx) return { ...r, value: i.title, code: "RxNorm " + rx };
      }
      for (const m of pinned.panel.medications.list) {
        const hit = RXNORM.find(([re]) => re.test(m.text));
        if (hit) return { ...r, value: m.text, code: "RxNorm " + hit[1] };
      }
      const m = pinned.panel.medications.list[0];
      return m ? { ...r, value: m.text, code: "RxNorm" } : r;
    }
    return r;
  });

  const pipeline = (
    <TransferPipeline
      resources={flowResources}
      tone={mode === "sidebar" ? "quiet" : "primary"}
      chartKey={activeSpecialty}
      patientName={formatDisplayName(snapshot.patient.name)}
      patientMrn={snapshot.patient.mrn}
      resourceCount={totalResources}
      biomarkerLabel={biomarkerLabel}
      onIdentityGateTriggered={(q) => setIdentityQuarantined(q)}
    />
  );

  const timeline = (
    <section className="wk-group" aria-labelledby="reconciled-h">
      <div className="wk-between">
        <h3 id="reconciled-h" className="wk-title">Chart timeline</h3>
        <button type="button" className="ms-quiet-btn" onClick={() => void refreshSnapshot()} disabled={refreshing} data-testid="refresh-snapshot-btn">
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      {refreshError && (
        <p className="wk-inline-error" role="alert">Couldn&apos;t refresh the live snapshot. Showing the last loaded chart.</p>
      )}
      {refreshing ? (
        <div className="wk-timeline">
          {metricTiles.map((t) => (
            <div key={t.id} className="wk-tile"><Skeleton lines={3} label="Loading live snapshot" testId="snapshot-skeleton" /></div>
          ))}
        </div>
      ) : (
        <ol className="wk-timeline">
          {metricTiles.map((tile, i) => (
            <li key={i} className={litTile === i ? "wk-tile ws-metric tr-lit" : "wk-tile ws-metric"} data-flip={"metric-" + i}>
              <span className="wk-label">{tile.label}</span>
              <MetricValue value={tile.value} />
              <span className="wk-label">{tile.sub}</span>
              <span className="wk-between wk-metric-foot">
                <span className="wk-code">{tile.code}</span>
                {tile.citeLabel && tile.evidenceId && (
                  <button
                    type="button"
                    className="wk-link"
                    aria-label={"Verify " + tile.citeLabel}
                    title={tile.citeLabel}
                    onClick={() => openCitation(tile.evidenceId!)}
                  >
                    Source
                  </button>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
      {provenance}
    </section>
  );

  const assistant = (
    <aside ref={tourRef} className="wk-assistant" aria-label="Live EHR Clinical AI Sidebar" data-testid="clinical-sidebar" data-flip="assistant" data-tour={tour.phase}>
      <div className="wk-between">
        <span className="hp-card-title-row">
          <SidebarDuotoneIcon />
          <h3 className="wk-title">Ask MediSync</h3>
        </span>
        <TourReplay active={tour.active} onReplay={() => void playTour()} />
      </div>

      <div className="tr-tabs" role="tablist" aria-label="Assistant sections">
        {(["chat", "note"] as const).map((p) => (
          <button key={p} type="button" role="tab" aria-selected={pane === p} onClick={() => { interrupt(); setPane(p); }} data-testid={"assistant-tab-" + p}>
            {p === "chat" ? "Chat" : "Note" + (note.length ? " · " + note.length : "")}
          </button>
        ))}
      </div>

      <SafetyPanelStrip key={activeSpecialty} panel={safetyPanel} compact={mode === "sidebar"} />

      <TourSteps phase={tour.phase} />
      {pane === "note" && (
        <div className="tr-note" role="tabpanel" data-testid="assistant-note">
          <span className="tr-note-label">Note draft · {formatDisplayName(snapshot.patient.name)}</span>
          {note.length ? note.map((n, i) => <p key={i}>{formatDisplayNamesInText(n)}</p>) : <p>Insert an answer from Chat to start a note.</p>}
        </div>
      )}
      <div className="ws-messages" aria-live="polite" data-testid="sidebar-messages" hidden={pane !== "chat"}>
        {messages.length === 0 && !chatBusy && !tour.active && (
          <p className="wk-body">Ask about this chart. Code status, allergies and medication conflicts are answered straight from the records.</p>
        )}
        {messages.map((m) =>
          m.role === "user" ? (
            <p key={m.id} className="wk-question ws-question">{m.text}</p>
          ) : m.retry ? (
            <ErrorState key={m.id} detail={formatDisplayNamesInText(m.text)} onRetry={() => void sendQuestion(m.retry!.question, m.retry!.action, true)} />
          ) : (
            <article key={m.id} className="wk-answer ws-answer tr-answer">
              {m.provenanceKind && (
                <>
                  <p className="wk-checked" data-testid="checked-line">
                    <CheckGlyph />
                    <span>
                      Checked <RollingCounter value={String(totalResources)} /> FHIR resources in <RollingCounter value={QUERY_MS} /> ms
                    </span>
                  </p>
                  <span>
                    {m.provenanceKind === "deterministic" ? (
                      <StatusPill tone="verified" testId="badge-deterministic">
                        Deterministic hard-route · aiUsed: false
                      </StatusPill>
                    ) : (
                      <StatusPill tone="neutral" testId="badge-model">Clinical sidebar model</StatusPill>
                    )}
                  </span>
                </>
              )}

              {lastAnswer?.id === m.id && tour.phase === "streaming" && (
                <ul className="tr-chart tr-chart-narrow" aria-label="Cited chart records">
                  {metricTiles.slice(0, 4).map((t, i) => (
                    <li key={t.id} className={litTile === i ? "tr-chart-card tr-lit" : "tr-chart-card"}>{t.label}</li>
                  ))}
                </ul>
              )}

              {lastAnswer?.id === m.id && (tour.phase === "conflict" || tour.phase === "inserting") && (
                <TourConflictLink conflict={tourConflict(pinned.panel)} />
              )}

              {m.view ? (
                <>
                  <p className="wk-headline">
                    {formatDisplayNamesInText(m.view.headline)}
                    {m.view.flag ? " · " + m.view.flag : ""}
                  </p>
                  {(m.view.date || m.view.qualifier) && (
                    <p className="wk-label">{[m.view.date, m.view.qualifier].filter(Boolean).join(" · ")}</p>
                  )}
                  {(m.view.lines ?? []).map((line, i) => (
                    <p key={i} className="wk-body">{formatDisplayNamesInText(line)}</p>
                  ))}
                  {m.view.headline.includes("Medication conflicts: none flagged") && (
                    <EmptyState title="No conflicts found" detail="The safety panel checked every listed medication." testId="chat-no-conflicts" />
                  )}
                  {(m.view.rows ?? []).length > 0 && (
                    <ul className="wk-result" data-testid="result-card">
                      {m.view.rows!.map((row, idx) => (
                        <li key={idx} className="wk-result-row">
                          <span className="wk-list-title">
                            {formatDisplayNamesInText(row.title)}
                            {row.badge ? " · " + row.badge : ""}
                            {row.date ? <span className="wk-label"> · {row.date}</span> : null}
                          </span>
                          {row.detail && <span className="wk-detail">{formatDisplayNamesInText(row.detail)}</span>}
                          {row.citations && row.citations.length > 0 && (
                            <span className="ws-row-cites">{row.citations.map(citeButton)}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <p className="wk-body">
                  {formatDisplayNamesInText(m.text)}
                  {m.streaming ? " …" : ""}
                </p>
              )}

              {m.citations && m.citations.length > 0 && !m.view?.rows?.length && (
                <div className="ws-row-cites">{m.citations.map(citeButton)}</div>
              )}


              {lastAnswer?.id === m.id && (
                <div className="wk-actions tr-actions">
                  <InsertNoteAction
                    autoRun={autoInsert}
                    tone={mode === "sidebar" ? "primary" : "quiet"}
                    onInsert={() => {
                      setNote((n) => [...n, m.view ? [m.view.headline, ...(m.view.lines ?? []), ...(m.view.rows ?? []).slice(0, 4).map((r) => "• " + r.title)].join("\n") : m.text]);
                      if (!autoInsert) window.setTimeout(() => setPane("note"), prefersReducedMotion() ? 0 : 600);
                    }}
                  />
                  <button
                    type="button"
                    className="ms-quiet-btn"
                    onClick={() => {
                      const c = m.citations?.[0] ?? m.view?.rows?.flatMap((r) => r.citations)[0];
                      const id = c?.itemId ?? lead.evidenceId;
                      if (id) openCitation(id);
                    }}
                    data-testid="view-source-btn"
                  >
                    View source
                  </button>
                </div>
              )}
            </article>
          ),
        )}
        {(tour.phase === "checking" || tour.phase === "sources") && <TourChecking key={tour.run} total={totalResources} phase={tour.phase} />}
        {tour.phase === "sources" && <TourSources sources={tourSources} />}
        {chatBusy && !tour.active && (
          <>
            <ClinicalProcessingIndicator />
            <Skeleton lines={3} label="Loading answer" testId="answer-skeleton" />
          </>
        )}
      </div>

      {note.length > 0 && (
        <p className="wk-label ms-badge-in" role="status" data-testid="note-status">
          <span>Note draft · <RollingCounter value={String(note.length)} /> {note.length === 1 ? "entry" : "entries"} added</span>
        </p>
      )}

      <SlidingPillTrack activeKey={selectedPrompt} className="hp-chips wk-prompts" ariaLabel="Suggested clinical prompts">
        {prompts.map((chip) => {
          const selected = chip.label === selectedPrompt;
          return (
            <button
              key={chip.label}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-disabled={chatBusy}
              className={selected ? "hp-chip hp-chip-active" : "hp-chip"}
              onClick={() => {
                if (chatBusy) return;
                interrupt();
                setPane("chat");
                setActivePrompt(chip.label);
                void sendQuestion(chip.question, chip.action);
              }}
            >
              {chip.label}
            </button>
          );
        })}
      </SlidingPillTrack>

      <form
        className="ws-form"
        onSubmit={(e) => {
          e.preventDefault();
          interrupt();
          setPane("chat");
          if (!chatBusy) void sendQuestion(inputText, "free_text");
        }}
      >
        <label htmlFor="sidebar-question-input" className="sr-only">
          Ask a clinical question about this chart
        </label>
        <input
          id="sidebar-question-input"
          className="ws-input tr-input"
          onFocus={interrupt}
          type="text"
          placeholder="Ask about this chart…"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          disabled={chatBusy}
        />
        <button type="submit" className="ws-send" disabled={chatBusy || !inputText.trim()} data-testid="sidebar-send-btn">
          {chatBusy ? "Checking…" : "Ask"}
        </button>
      </form>
      <p className="wk-label" data-testid="assistant-footer">MediSync · Grounded in chart</p>
    </aside>
  );

  const specialtyTabs = (rail: boolean) => (
    <SlidingPillTrack
      activeKey={activeSpecialty}
      className={rail ? "wk-rail-list ws-spec-tabs" : "ht-toggle ws-spec-tabs"}
      ariaLabel="Clinical specialty switcher"
    >
      {SPECIALTY_TABS.map((tab) => {
        const active = activeSpecialty === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={rail ? "wk-rail-item" : active ? "ht-toggle-btn ht-toggle-btn-active" : "ht-toggle-btn"}
            onClick={() => handleSwitchSpecialty(tab.id)}
            data-testid={"spec-tab-" + tab.id}
          >
            {rail ? (
              <>
                <span className="wk-rail-name">{tab.label}</span>
                <span className="wk-rail-count">
                  <RollingCounter value={String(resourceTotal(liveSuite[tab.id]))} ariaLabel={resourceTotal(liveSuite[tab.id]) + " resources"} />
                </span>
              </>
            ) : (
              tab.label
            )}
          </button>
        );
      })}
    </SlidingPillTrack>
  );

  const clinician = (
    <div className="hp-clinician">
      {/* eslint-disable-next-line @next/next/no-img-element -- static local avatar avoids Next image inline styles under strict CSP */}
      <img src="/images/clinician-avatar.png" alt="" width={40} height={40} className="hp-avatar" />
      <div className="hp-clinician-meta">
        <span className="hp-clinician-name">Dr. Elena Ramirez</span>
        <span className="hp-clinician-role">Attending · Emergency Medicine</span>
      </div>
    </div>
  );

  if (mode === "sidebar") {
    return (
      <>
        <div className="home-stage wk-stage">
          <div ref={flipRef} className="wk-app" id="workspace" role="region" aria-label="Interactive MediSync clinical workspace">
            <nav className="wk-rail" aria-label="Charts">
              <div className="wk-rail-brand">
                <span className="wk-title">MediSync</span>
                <span className="wk-label">Chart review · synthetic</span>
              </div>
              <div className="wk-rail-section">
                <span className="wk-label wk-rail-heading">Specialties</span>
                {specialtyTabs(true)}
              </div>
              <div className="wk-rail-foot">{clinician}</div>
            </nav>

            <div className="wk-content">
              <header className="wk-header" data-flip="header">
                <div className="wk-header-copy">
                  <h2 className="wk-h2 snap-patient-name">
                    {formatDisplayName(snapshot.patient.name)} · {snapshot.patient.age}
                    {snapshot.patient.sex}
                  </h2>
                  <p className="wk-label">
                    {snapshot.complaintLabel} · MRN {snapshot.patient.mrn} · {loaded.dataSource}
                  </p>
                </div>
                {safetyPanel.identityWarning !== null ? (
                  <StatusPill tone="blocked">Mismatch quarantined</StatusPill>
                ) : (
                  <StatusPill tone="verified">Identity verified</StatusPill>
                )}
              </header>

              <KpiRow items={kpis} />

              <div className="wk-columns">
                <div className="wk-main">
                  <section className="wk-group" aria-labelledby="wk-safety-h">
                    <h3 id="wk-safety-h" className="wk-title">Safety</h3>
                    <SafetyTiles panel={safetyPanel} />
                  </section>
                  <div data-flip="meter">
                    <ResourceMeter segments={segments} onCite={openCitation} />
                  </div>
                  {timeline}
                  <section className="wk-group" aria-labelledby="pages-h" data-flip="pages">
                    <div className="wk-between">
                      <h3 id="pages-h" className="wk-title">Referral fax</h3>
                      <button type="button" className="ms-quiet-btn" onClick={() => setPagesVerified((v) => !v)} data-testid="app-verify-pages-btn">
                        {pagesVerified ? "Reset" : "Verify pages"}
                      </button>
                    </div>
                    <div ref={pagesRef}>
                      <PageStack verified={pagesVerified} />
                    </div>
                  </section>
                </div>
                {assistant}
              </div>
            </div>
          </div>
        </div>
        <div id="transfer" className="home-section ws-breakout">
          <div className="home-section-head">
            <h2 className="home-h2">Bring outside records into the sidebar.</h2>
            <p className="home-section-lede">
              Pull a FHIR R4 bundle between Epic and Oracle Health (Cerner) and scan a referral fax
              through the page-level identity gate before anything reaches the model.
            </p>
          </div>
          <div className="ht-stage">{pipeline}</div>
        </div>
      </>
    );
  }

  return (
    <div className="home-stage">
      <div ref={flipRef} className="hp-shell wk-demo" role="region" aria-label="Interactive MediSync clinical workspace">
        <div className="wk-demo-top" data-flip="demo-top">
          <div className="wk-header">
            <div className="wk-header-copy">
              <h2 className="wk-h2 snap-patient-name">
                {formatDisplayName(snapshot.patient.name)} · {snapshot.patient.age}
                {snapshot.patient.sex}
              </h2>
              <p className="wk-label">
                {snapshot.complaintLabel} · MRN {snapshot.patient.mrn} · {loaded.dataSource}
              </p>
            </div>
            {clinician}
          </div>
          {specialtyTabs(false)}
          <KpiRow items={kpis} />
        </div>

        <div id="transfer" data-flip="transfer">{pipeline}</div>

        <div className="wk-columns wk-demo-columns" id="workspace">
          <div className="wk-main wk-demo-main" data-flip="demo-main">
            {timeline}
            <ResourceMeter segments={segments} onCite={openCitation} />
          </div>
          {assistant}
        </div>
      </div>
    </div>
  );
}
