"use client";

import React, { useMemo, useRef, useState } from "react";
import type { CitedBullet, QuickAction } from "@/lib/clinical-ai";
import type { ProviderAnswerView, ProviderCitation } from "@/lib/clinical-suggested";
import { createSseParser } from "@/lib/clinical-stream";
import { draftTransferSoapNote } from "@/lib/clinical-ai";
import type {
  ClinicalSourceItem,
  OcrDocument,
  PatientClinicalContext,
} from "@/lib/clinical-chart";
import type {
  ClinicalSnapshot,
  SnapshotEvidence,
  SpecialtySnapshotId,
  SpecialtySnapshotSuite,
} from "@/lib/clinical-snapshot";
import { ChestPainSnapshotPanel } from "./chest-pain-snapshot";
import {
  ElderlyFallSnapshotPanel,
  ObgynSnapshotPanel,
  PediatricsSnapshotPanel,
} from "./specialty-snapshots";
import { detectClinicalConflicts, type ClinicalConflict } from "@/lib/clinical-conflicts";
import "./clinical-sidebar.css";

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  bullets?: CitedBullet[];
  citations?: { itemId: string; label: string }[];
  view?: ProviderAnswerView;
  streaming?: boolean;
};

type SidebarChatPayload = {
  answer?: string;
  bullets?: CitedBullet[];
  citations?: { itemId: string; label: string }[];
  view?: ProviderAnswerView;
  provider?: { label: string };
  error?: string;
};

type AttachedNoteResult = {
  docId: string;
  sha256: string;
  targetLabel: string;
  attachedAt: string;
  loincCode: string;
};

type SidebarTab = "chat" | "docs" | "conflicts" | "note";
export type ComplaintView = "transfer" | SpecialtySnapshotId;

const SPECIALTY_CHIPS: Record<
  SpecialtySnapshotId,
  { label: string; action: QuickAction; prompt: string; testId: string }
> = {
  "chest-pain": {
    label: "Chest Pain Workup",
    action: "chest_pain_workup",
    prompt: "Chest Pain Workup: summarize troponin, NT-proBNP, echo, cath, surgeries, and blood thinners",
    testId: "chip-chest-pain-workup",
  },
  "elderly-fall": {
    label: "Fall & Beers Review",
    action: "elderly_fall_workup",
    prompt: "Fall & Beers Review: summarize blood thinners, Beers Criteria meds, PT/OT notes, and joint replacements",
    testId: "chip-elderly-fall-workup",
  },
  obgyn: {
    label: "OB/GYN Summary",
    action: "obgyn_summary",
    prompt: "OB/GYN Summary: summarize blood type & T&S, LMP, transvaginal ultrasound, Pap, STI panel, and hemoglobin",
    testId: "chip-obgyn-summary",
  },
  pediatrics: {
    label: "Pediatric Summary",
    action: "pediatric_summary",
    prompt: "Pediatric Summary: summarize vaccinations, prior X-rays, weight, allergies, and active meds",
    testId: "chip-pediatric-summary",
  },
};

// Recommended clinical questions shown in the Chat tab, tailored to the active clinical view.
const SUGGESTED_QUESTIONS: Record<"chart" | SpecialtySnapshotId, string[]> = {
  chart: [
    "Recent med changes?",
    "Last echo & EF?",
    "Last troponin?",
    "Last cath?",
    "Procedures in last 6 months?",
    "On blood thinners?",
    "Last NT-proBNP?",
    "Active allergies?",
  ],
  "chest-pain": [
    "Recent med changes?",
    "Last troponin?",
    "Last NT-proBNP?",
    "Last echo & EF?",
    "Last cath?",
    "Procedures in last 6 months?",
    "On blood thinners?",
  ],
  "elderly-fall": [
    "On blood thinners?",
    "Beers Criteria meds?",
    "Prior hip/knee replacement?",
    "PT & OT notes?",
  ],
  obgyn: ["Blood type & Rh?", "Last TVUS?", "LMP & hemoglobin?", "Pap & STI results?"],
  pediatrics: ["Vaccines due?", "Prior X-rays?", "Weight & allergies?"],
};

const QUICK_CHIPS: { label: string; action: QuickAction; prompt: string; alert?: boolean }[] = [
  { label: "Problems", action: "problems", prompt: "Summarize active problems and diagnoses" },
  { label: "Meds", action: "meds", prompt: "Summarize active medications and flag dose changes" },
  { label: "Allergies", action: "allergies", prompt: "List documented allergies and safety risks" },
  { label: "Labs", action: "labs", prompt: "Show recent labs and vitals" },
  { label: "Scanned Docs", action: "scanned_docs", prompt: "What changed in the scanned discharge summary?" },
  {
    label: "Flag Conflicts",
    action: "conflicts",
    prompt: "Flag medication conflicts, dose mismatches, and duplicates",
    alert: true,
  },
  { label: "Transfer Note", action: "transfer_note", prompt: "Draft a clinician transfer summary note" },
];


function ProviderCites({
  cites,
  activeItemId,
  onCite,
}: {
  cites: ProviderCitation[];
  activeItemId: string | null | undefined;
  onCite: (id: string) => void;
}) {
  if (cites.length === 0) return null;
  return (
    <span className="pv-cites">
      {cites.map((c) => (
        <button
          key={c.itemId}
          type="button"
          className={`cw-cite-pill pv-pill ${c.itemId.startsWith("ocr-") ? "ocr-pill" : ""} ${activeItemId === c.itemId ? "active" : ""}`}
          onClick={() => onCite(c.itemId)}
          title="Verify source"
        >
          {c.label}
        </button>
      ))}
    </span>
  );
}

/** Provider-first answer: bold clinical headline + short date, crisp lines, compact cited rows. */
function ProviderAnswer({
  view,
  activeItemId,
  onCite,
}: {
  view: ProviderAnswerView;
  activeItemId: string | null | undefined;
  onCite: (id: string) => void;
}) {
  const rows = view.rows ?? [];
  return (
    <div className={`pv-answer pv-tone-${view.tone ?? "default"}`} data-testid="provider-answer">
      <div className="pv-head">
        <strong className="pv-headline">{view.headline}</strong>
        {view.flag && <span className={`pv-flag pv-flag-${view.flag.toLowerCase()}`}>{view.flag}</span>}
        {view.date && <span className="pv-date">· {view.date}</span>}
        {view.qualifier && <span className="pv-qual">({view.qualifier})</span>}
        <ProviderCites cites={view.citations} activeItemId={activeItemId} onCite={onCite} />
      </div>
      {(view.lines ?? []).map((line, i) => (
        <div key={i} className="pv-line">
          {line}
        </div>
      ))}
      {rows.length > 0 && (
        <ul className="pv-rows">
          {rows.map((r, i) => (
            <li key={i} className="pv-row">
              <div className="pv-row-main">
                {r.badge && <span className={`pv-badge pv-badge-${r.badge.toLowerCase()}`}>{r.badge}</span>}
                <span className="pv-row-title">{r.title}</span>
                {r.date && <span className="pv-date">· {r.date}</span>}
                <ProviderCites cites={r.citations} activeItemId={activeItemId} onCite={onCite} />
              </div>
              {r.detail && <div className="pv-row-detail">{r.detail}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ClinicalWorkspace({
  patients,
  initialProviderLabel,
  chestPainSnapshot,
  specialtySnapshots,
  initialPatientName,
  initialView,
}: {
  patients: PatientClinicalContext[];
  initialProviderLabel: string;
  chestPainSnapshot?: ClinicalSnapshot;
  specialtySnapshots?: SpecialtySnapshotSuite;
  /** EHR embed: preselect the chart patient by display-name prefix. */
  initialPatientName?: string;
  /** EHR embed: open on a given clinical view. */
  initialView?: ComplaintView;
}) {
  const [selectedPatientId, setSelectedPatientId] = useState<string>(
    (initialPatientName
      ? patients.find((p) => p.displayName.startsWith(initialPatientName))?.patientId
      : undefined) ??
      patients[0]?.patientId ??
      "",
  );
  const [ocrByPatient, setOcrByPatient] = useState<Record<string, OcrDocument>>({});
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const resolvedChestPain = specialtySnapshots?.["chest-pain"] ?? chestPainSnapshot;
  const hasSnapshots = Boolean(specialtySnapshots || resolvedChestPain);
  const [complaintView, setComplaintView] = useState<ComplaintView>(
    initialView ?? (hasSnapshots ? "chest-pain" : "transfer"),
  );
  const [snapshotVerifyId, setSnapshotVerifyId] = useState<string | null>(null);
  const snapshotProvRef = useRef<HTMLDivElement | null>(null);
  const activeSpecialty: SpecialtySnapshotId | undefined =
    complaintView === "transfer" ? undefined : complaintView;
  const activeSpecialtySnapshot =
    complaintView === "chest-pain"
      ? resolvedChestPain
      : complaintView === "elderly-fall"
        ? specialtySnapshots?.["elderly-fall"]
        : complaintView === "obgyn"
          ? specialtySnapshots?.obgyn
          : complaintView === "pediatrics"
            ? specialtySnapshots?.pediatrics
            : undefined;
  const [activeTab, setActiveTab] = useState<SidebarTab>("chat");
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrError, setOcrError] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      text: "Grounded in this patient's incoming FHIR bundle and any uploaded scanned PDFs/faxes. Click a summary chip or ask a question — every claim links back to its exact FHIR resource or OCR line.",
    },
  ]);
  const [inputText, setInputText] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [providerLabel, setProviderLabel] = useState(initialProviderLabel);

  // Transfer / SOAP Note state
  const [noteFormat, setNoteFormat] = useState<"transfer" | "soap">("transfer");
  const [noteText, setNoteText] = useState<string>("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [attachedNote, setAttachedNote] = useState<AttachedNoteResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const msgSeqRef = useRef<number>(1);
  const provenanceRef = useRef<HTMLDivElement | null>(null);

  const basePatient = useMemo(
    () => patients.find((p) => p.patientId === selectedPatientId) ?? patients[0],
    [patients, selectedPatientId],
  );

  const activeContext = useMemo<PatientClinicalContext | null>(() => {
    if (!basePatient) return null;
    const ocrDoc = ocrByPatient[basePatient.patientId] ?? null;
    return { ...basePatient, ocrDocument: ocrDoc };
  }, [basePatient, ocrByPatient]);

  const conflicts = useMemo<ClinicalConflict[]>(() => {
    if (!activeContext) return [];
    return detectClinicalConflicts({
      fhirItems: activeContext.items,
      ocrItems: activeContext.ocrDocument?.extractedItems ?? [],
      destinationItems: activeContext.destinationItems ?? [],
    });
  }, [activeContext]);

  const allItemsMap = useMemo(() => {
    const map = new Map<string, ClinicalSourceItem>();
    if (!activeContext) return map;
    for (const i of activeContext.items) map.set(i.id, i);
    for (const i of activeContext.destinationItems ?? []) map.set(i.id, i);
    for (const i of activeContext.ocrDocument?.extractedItems ?? []) map.set(i.id, i);
    return map;
  }, [activeContext]);

  const activeProvenanceItem = activeItemId ? (allItemsMap.get(activeItemId) ?? null) : null;
  const snapshotEvidenceMap = useMemo(() => {
    const map = new Map<string, SnapshotEvidence>();
    for (const e of resolvedChestPain?.evidence ?? []) map.set(e.id, e);
    for (const e of specialtySnapshots?.["elderly-fall"]?.evidence ?? []) map.set(e.id, e);
    for (const e of specialtySnapshots?.obgyn?.evidence ?? []) map.set(e.id, e);
    for (const e of specialtySnapshots?.pediatrics?.evidence ?? []) map.set(e.id, e);
    return map;
  }, [resolvedChestPain, specialtySnapshots]);
  const activeSnapshotEvidence = snapshotVerifyId
    ? (snapshotEvidenceMap.get(snapshotVerifyId) ?? null)
    : null;

  function verifySnapshotSource(id: string) {
    setSnapshotVerifyId(id);
    setTimeout(() => {
      snapshotProvRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 30);
  }

  if (!activeContext) return null;

  const criticalCount = conflicts.filter((c) => c.severity === "critical").length;
  const warningCount = conflicts.filter((c) => c.severity === "warning").length;

  function handleSelectPatient(nextId: string) {
    setSelectedPatientId(nextId);
    setActiveItemId(null);
    setOcrError(null);
    setAttachedNote(null);
    setNoteText("");
    setMessages([
      {
        id: `welcome-${nextId}`,
        role: "assistant",
        text: "Switched patient context. Ask a question or click a quick chip to inspect FHIR resources, OCR documents, and reconciliation alerts.",
      },
    ]);
  }

  function openProvenance(itemId: string) {
    if (itemId.startsWith("snap-")) {
      verifySnapshotSource(itemId);
      return;
    }
    setActiveItemId(itemId);
    setTimeout(() => {
      provenanceRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 30);
  }

  async function loadSampleOcr() {
    if (!activeContext) return;
    setOcrBusy(true);
    setOcrError(null);
    try {
      const res = await fetch("/api/sidebar-ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sample: true,
          patientName: activeContext.displayName,
          existingItems: activeContext.items,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; document?: OcrDocument; error?: string };
      if (!res.ok || !json.ok || !json.document) {
        setOcrError(json.error ?? "Failed to load sample scanned discharge summary.");
        return;
      }
      setOcrByPatient((prev) => ({ ...prev, [activeContext.patientId]: json.document! }));
      const firstMed = json.document.extractedItems.find((i) => i.category === "medication");
      if (firstMed) setActiveItemId(firstMed.id);
    } catch {
      setOcrError("Network error while loading sample scanned document.");
    } finally {
      setOcrBusy(false);
    }
  }

  async function uploadOcrFile(file: File) {
    if (!activeContext) return;
    setOcrBusy(true);
    setOcrError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/sidebar-ocr", { method: "POST", body: fd });
      const json = (await res.json()) as { ok?: boolean; document?: OcrDocument; error?: string };
      if (!res.ok || !json.ok || !json.document) {
        setOcrError(json.error ?? "Could not extract clinical text from this file.");
        return;
      }
      setOcrByPatient((prev) => ({ ...prev, [activeContext.patientId]: json.document! }));
      if (json.document.extractedItems[0]) {
        setActiveItemId(json.document.extractedItems[0].id);
      }
    } catch {
      setOcrError("Network error while extracting document.");
    } finally {
      setOcrBusy(false);
    }
  }

  async function sendQuestion(
    question: string,
    action: QuickAction = "free_text",
    snapshot?: SpecialtySnapshotId,
  ) {
    if (!activeContext || !question.trim() || chatBusy) return;
    if (action === "transfer_note") {
      handleDraftNote("transfer");
      return;
    }
    setActiveTab("chat");
    setSidebarOpen(true);
    const userMsg: ChatMessage = {
      id: `u-${msgSeqRef.current++}`,
      role: "user",
      text: question.trim(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setInputText("");
    setChatBusy(true);
    const streamId = `s-${msgSeqRef.current++}`;
    try {
      const res = await fetch("/api/sidebar-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({
          question: question.trim(),
          action,
          context: activeContext,
          stream: true,
          ...(snapshot ? { snapshot } : {}),
        }),
      });
      const isSse = (res.headers.get("content-type") ?? "").includes("text/event-stream");
      let data: SidebarChatPayload;
      if (res.ok && isSse && res.body) {
        // Progressive SSE: show live text as deltas arrive, then swap in the structured final answer.
        let streamed = "";
        let finalData: SidebarChatPayload | null = null;
        let streamError: string | null = null;
        const upsert = (text: string) =>
          setMessages((prev) => {
            const msg: ChatMessage = { id: streamId, role: "assistant", text, streaming: true };
            return prev.some((m) => m.id === streamId)
              ? prev.map((m) => (m.id === streamId ? msg : m))
              : [...prev, msg];
          });
        const parser = createSseParser((event, payload) => {
          const p = payload as SidebarChatPayload & { text?: string };
          if (event === "delta" && typeof p.text === "string") {
            streamed += p.text;
            upsert(streamed);
          } else if (event === "done") {
            finalData = p;
          } else if (event === "error") {
            streamError = p.error ?? "stream error";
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
        setMessages((prev) => prev.filter((m) => m.id !== streamId));
        if (!finalData) {
          setMessages((prev) => [
            ...prev,
            {
              id: `e-${msgSeqRef.current++}`,
              role: "assistant",
              text: streamError ?? "Unable to answer right now. Try again in a moment.",
            },
          ]);
          return;
        }
        data = finalData;
      } else {
        // Fallback: plain JSON response (older servers or streaming disabled).
        data = (await res.json()) as SidebarChatPayload;
        if (!res.ok) data = { error: data.error };
      }
      if (!data.answer) {
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${msgSeqRef.current++}`,
            role: "assistant",
            text: data.error ?? "Unable to answer right now. Try again in a moment.",
          },
        ]);
        return;
      }
      const finalAnswer = data;
      if (finalAnswer.provider?.label) setProviderLabel(finalAnswer.provider.label);
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${msgSeqRef.current++}`,
          role: "assistant",
          text: finalAnswer.answer!,
          bullets: finalAnswer.bullets ?? [],
          citations: finalAnswer.citations ?? [],
          view: finalAnswer.view,
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== streamId),
        {
          id: `e-${msgSeqRef.current++}`,
          role: "assistant",
          text: "Network error reaching /api/sidebar-chat.",
        },
      ]);
    } finally {
      setChatBusy(false);
    }
  }

  function handleDraftNote(fmt: "transfer" | "soap") {
    if (!activeContext) return;
    setNoteFormat(fmt);
    const drafted = draftTransferSoapNote(activeContext, conflicts, fmt);
    setNoteText(drafted);
    setAttachedNote(null);
    setActiveTab("note");
    setSidebarOpen(true);
  }

  async function handleAttachNote() {
    if (!activeContext || !noteText.trim() || noteBusy) return;
    setNoteBusy(true);
    try {
      const res = await fetch("/api/sidebar-note", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId: activeContext.patientId,
          patientName: activeContext.displayName,
          targetLabel: activeContext.targetLabel,
          format: noteFormat,
          noteText,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        documentReference?: { id: string; type?: { coding?: { code?: string }[] } };
        sha256?: string;
        targetLabel?: string;
        attachedAt?: string;
      };
      if (res.ok && data.ok && data.documentReference) {
        setAttachedNote({
          docId: data.documentReference.id,
          sha256: data.sha256 ?? "",
          targetLabel: data.targetLabel ?? activeContext.targetLabel,
          attachedAt: data.attachedAt ?? new Date().toISOString(),
          loincCode: data.documentReference.type?.coding?.[0]?.code ?? "18761-7",
        });
      }
    } finally {
      setNoteBusy(false);
    }
  }

  const ocrDoc = activeContext.ocrDocument;

  return (
    <div className={`demo-with-sidebar ${sidebarOpen ? "sidebar-open" : ""}`}>
      <section className="clinical-workspace" aria-labelledby="cw-heading">
        <div className="cw-header">
          <div className="cw-header-left">
            <span className="cw-eyebrow">Clinical AI · OCR &amp; Safety Reconciliation</span>
            <h2 id="cw-heading">Scanned Document OCR &amp; Conflict Guard</h2>
          </div>
          <div className="cw-controls">
            <label htmlFor="cw-patient-select" className="subtle cw-label-sm">
              Active chart:
            </label>
            <select
              id="cw-patient-select"
              className="cw-select"
              value={activeContext.patientId}
              onChange={(e) => handleSelectPatient(e.target.value)}
            >
              {patients.map((p) => (
                <option key={p.patientId} value={p.patientId}>
                  {p.displayName} (MRN {p.mrn})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="cw-btn cw-btn-soft"
              onClick={() => handleDraftNote("transfer")}
            >
              Draft Transfer / SOAP Note
            </button>
            <button
              type="button"
              className="cw-btn cw-btn-primary"
              onClick={() => setSidebarOpen((v) => !v)}
              data-testid="toggle-ai-sidebar"
            >
              {sidebarOpen ? "Hide AI Sidebar" : "Open Clinical AI Sidebar"}
            </button>
          </div>
        </div>

        {hasSnapshots && (
          <div className="cw-complaint-bar" role="group" aria-label="Chief complaint / specialty view">
            <span className="cw-complaint-label">Clinical view:</span>
            <button
              type="button"
              className={`cw-complaint-btn ${complaintView === "transfer" ? "active" : ""}`}
              aria-pressed={complaintView === "transfer"}
              onClick={() => {
                setComplaintView("transfer");
                setSnapshotVerifyId(null);
              }}
              data-testid="complaint-transfer"
            >
              Transfer Chart Review
            </button>
            {resolvedChestPain && (
              <button
                type="button"
                className={`cw-complaint-btn ${complaintView === "chest-pain" ? "active" : ""}`}
                aria-pressed={complaintView === "chest-pain"}
                onClick={() => {
                  setComplaintView("chest-pain");
                  setSnapshotVerifyId(null);
                }}
                data-testid="complaint-chest-pain"
              >
                Chest Pain (ED)
              </button>
            )}
            {specialtySnapshots?.["elderly-fall"] && (
              <button
                type="button"
                className={`cw-complaint-btn view-elderly-fall ${complaintView === "elderly-fall" ? "active" : ""}`}
                aria-pressed={complaintView === "elderly-fall"}
                onClick={() => {
                  setComplaintView("elderly-fall");
                  setSnapshotVerifyId(null);
                }}
                data-testid="complaint-elderly-fall"
              >
                Elderly Fall
              </button>
            )}
            {specialtySnapshots?.obgyn && (
              <button
                type="button"
                className={`cw-complaint-btn view-obgyn ${complaintView === "obgyn" ? "active" : ""}`}
                aria-pressed={complaintView === "obgyn"}
                onClick={() => {
                  setComplaintView("obgyn");
                  setSnapshotVerifyId(null);
                }}
                data-testid="complaint-obgyn"
              >
                OB/GYN
              </button>
            )}
            {specialtySnapshots?.pediatrics && (
              <button
                type="button"
                className={`cw-complaint-btn view-pediatrics ${complaintView === "pediatrics" ? "active" : ""}`}
                aria-pressed={complaintView === "pediatrics"}
                onClick={() => {
                  setComplaintView("pediatrics");
                  setSnapshotVerifyId(null);
                }}
                data-testid="complaint-pediatrics"
              >
                Pediatrics
              </button>
            )}
          </div>
        )}

        {complaintView === "chest-pain" && resolvedChestPain && (
          <ChestPainSnapshotPanel
            snapshot={resolvedChestPain}
            activeId={snapshotVerifyId}
            onVerify={verifySnapshotSource}
          />
        )}
        {complaintView === "elderly-fall" && specialtySnapshots?.["elderly-fall"] && (
          <ElderlyFallSnapshotPanel
            snapshot={specialtySnapshots["elderly-fall"]}
            activeId={snapshotVerifyId}
            onVerify={verifySnapshotSource}
          />
        )}
        {complaintView === "obgyn" && specialtySnapshots?.obgyn && (
          <ObgynSnapshotPanel
            snapshot={specialtySnapshots.obgyn}
            activeId={snapshotVerifyId}
            onVerify={verifySnapshotSource}
          />
        )}
        {complaintView === "pediatrics" && specialtySnapshots?.pediatrics && (
          <PediatricsSnapshotPanel
            snapshot={specialtySnapshots.pediatrics}
            activeId={snapshotVerifyId}
            onVerify={verifySnapshotSource}
          />
        )}

        {activeSnapshotEvidence && (
          <div
            ref={snapshotProvRef}
            className="cw-provenance"
            data-testid="snapshot-provenance-viewer"
          >
            <div className="cw-prov-head">
              <div>
                <div className="cw-prov-title">
                  Source Provenance Verified · {activeSnapshotEvidence.citationLabel}
                </div>
                <div className="cw-prov-meta">
                  {activeSnapshotEvidence.provenance.kind === "ocr"
                    ? `${activeSnapshotEvidence.provenance.sourceEhr} · ${activeSnapshotEvidence.provenance.filename} · Page ${activeSnapshotEvidence.provenance.page}, Line ${activeSnapshotEvidence.provenance.lineStart} (§${activeSnapshotEvidence.provenance.section})`
                    : `${activeSnapshotEvidence.provenance.sourceEhr} · FHIR R4 ${activeSnapshotEvidence.provenance.resourceType}/${activeSnapshotEvidence.provenance.fhirId} · ${activeSnapshotEvidence.provenance.sourcePath}`}
                </div>
              </div>
              <button
                type="button"
                className="ev-icon-btn"
                onClick={() => setSnapshotVerifyId(null)}
              >
                Close
              </button>
            </div>
            <div className="cw-prov-body">
              {activeSnapshotEvidence.provenance.kind === "ocr" ? (
                <div>
                  {activeSnapshotEvidence.provenance.pageLines.map((line, i) => {
                    const prov = activeSnapshotEvidence.provenance;
                    const lineNo = i + 1;
                    const isHit =
                      prov.kind === "ocr" && lineNo >= prov.lineStart && lineNo <= prov.lineEnd;
                    return (
                      <div key={lineNo} className={`cw-ocr-line ${isHit ? "highlighted" : ""}`}>
                        <span className="cw-ocr-lineno">{lineNo}</span>
                        <span>{line || " "}</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <pre className="cw-fhir-pre">{activeSnapshotEvidence.provenance.snippet}</pre>
              )}
            </div>
          </div>
        )}

        <div className="cw-grid">
          {/* OCR / Scanned PDF & Fax Drop-Zone */}
          <div className="cw-card">
            <div className="cw-card-head">
              <span className="cw-card-title">Scanned PDF / Fax OCR Drop-Zone</span>
              {ocrDoc && (
                <span className="pill pill-fhir cw-pill-xs">
                  {ocrDoc.extractedItems.length} items extracted
                </span>
              )}
            </div>

            <div
              className={`cw-dropzone ${isDragging ? "dragging" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const f = e.dataTransfer.files?.[0];
                if (f) void uploadOcrFile(f);
              }}
            >
              <p className="cw-dropzone-text">
                Drop a scanned PDF, fax image, or clinical note (.pdf, .txt, .png) to extract
                meds, problems, allergies, and labs with line-level provenance.
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.txt,.md,.png,.jpg,.jpeg"
                className="cw-hidden-file"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadOcrFile(f);
                }}
              />
              <div className="cw-dropzone-actions">
                <button
                  type="button"
                  className="cw-btn"
                  disabled={ocrBusy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Upload PDF / Note
                </button>
                <button
                  type="button"
                  className="cw-btn cw-btn-primary"
                  disabled={ocrBusy}
                  onClick={() => void loadSampleOcr()}
                  data-testid="load-sample-ocr"
                >
                  {ocrBusy ? "Extracting OCR…" : "Load Sample Scanned Discharge Summary"}
                </button>
              </div>
              {ocrError && (
                <p className="cw-error-text">{ocrError}</p>
              )}
            </div>

            {ocrDoc && (
              <div className="cw-ocr-summary">
                <div className="cw-ocr-meta-row">
                  <strong className="mono">{ocrDoc.filename}</strong>
                  <span>
                    {ocrDoc.pages.length} page · {ocrDoc.method}
                  </span>
                </div>
                <div className="cw-ocr-pills">
                  {ocrDoc.extractedItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`cw-cite-pill ocr-pill ${activeItemId === item.id ? "active" : ""}`}
                      onClick={() => openProvenance(item.id)}
                    >
                      {item.citationLabel}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Clinical Conflict & Duplicate Highlighter */}
          <div className="cw-card">
            <div className="cw-card-head">
              <span className="cw-card-title">Clinical Conflict &amp; Duplicate Guard</span>
              <span className={`cw-conflict-summary ${criticalCount > 0 ? "has-critical" : ""}`}>
                {criticalCount > 0
                  ? `${criticalCount} critical · ${warningCount} warning`
                  : conflicts.length > 0
                    ? `${conflicts.length} review ${conflicts.length === 1 ? "item" : "items"}`
                    : "All clear"}
              </span>
            </div>

            {conflicts.length === 0 ? (
              <p className="cw-dropzone-text">
                No conflicts detected between incoming FHIR resources and destination baseline.
                Load a scanned discharge summary to run cross-source safety checks.
              </p>
            ) : (
              <div className="cw-conflict-list">
                {conflicts.map((c) => (
                  <article key={c.id} className={`cw-conflict-item sev-${c.severity}`}>
                    <div className="cw-conflict-top">
                      <span className="cw-conflict-title">{c.title}</span>
                      <span className={`cw-sev-badge ${c.severity}`}>{c.severity}</span>
                    </div>
                    <p className="cw-conflict-detail">{c.detail}</p>
                    <p className="cw-conflict-rec">{c.recommendation}</p>
                    {c.citations.length > 0 && (
                      <div className="cw-ocr-pills">
                        {c.citations.map((cite) => {
                          const isOcr = cite.id.startsWith("ocr-");
                          return (
                            <button
                              key={cite.id}
                              type="button"
                              className={`cw-cite-pill ${isOcr ? "ocr-pill" : ""} ${activeItemId === cite.id ? "active" : ""}`}
                              onClick={() => openProvenance(cite.id)}
                            >
                              Verify: {cite.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Click-to-Verify Source Provenance Viewer */}
        {activeProvenanceItem && (
          <div ref={provenanceRef} className="cw-provenance" data-testid="provenance-viewer">
            <div className="cw-prov-head">
              <div>
                <div className="cw-prov-title">
                  Source Provenance Verified · {activeProvenanceItem.citationLabel}
                </div>
                <div className="cw-prov-meta">
                  {activeProvenanceItem.provenance.kind === "ocr"
                    ? `${activeProvenanceItem.provenance.filename} · Page ${activeProvenanceItem.provenance.page}, Line ${activeProvenanceItem.provenance.lineStart} (§${activeProvenanceItem.provenance.section})`
                    : `FHIR R4 ${activeProvenanceItem.provenance.resourceType}/${activeProvenanceItem.provenance.fhirId}${activeProvenanceItem.provenance.sourcePath ? ` · ${activeProvenanceItem.provenance.sourcePath}` : ""}`}
                </div>
              </div>
              <button
                type="button"
                className="ev-icon-btn"
                onClick={() => setActiveItemId(null)}
              >
                Close
              </button>
            </div>

            <div className="cw-prov-body">
              {activeProvenanceItem.provenance.kind === "ocr" && ocrDoc ? (() => {
                const ocrProv = activeProvenanceItem.provenance;
                return (
                <div>
                  {(
                    ocrDoc.pages.find(
                      (p) => p.page === ocrProv.page,
                    )?.lines ?? []
                  ).map((line, i) => {
                    const lineNo = i + 1;
                    const isHit =
                      lineNo >= ocrProv.lineStart &&
                      lineNo <= ocrProv.lineEnd;
                    return (
                      <div
                        key={lineNo}
                        className={`cw-ocr-line ${isHit ? "highlighted" : ""}`}
                      >
                        <span className="cw-ocr-lineno">{lineNo}</span>
                        <span>{line || " "}</span>
                      </div>
                    );
                  })}
                </div>
                );
              })() : (
                <pre className="cw-fhir-pre">{activeProvenanceItem.provenance.snippet}</pre>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Docked Right-Hand Evidently-Style Clinical AI Sidebar */}
      {!sidebarOpen ? (
        <button
          type="button"
          className="ev-sidebar-launcher"
          onClick={() => setSidebarOpen(true)}
        >
          <span>Clinical AI Sidebar</span>
          {criticalCount > 0 && <span className="ev-tab-count">{criticalCount}</span>}
        </button>
      ) : (
        <aside className="ev-sidebar" aria-label="MediSync Clinical AI Sidebar" data-testid="clinical-ai-sidebar">
          <div className="ev-head">
            <div className="ev-brand">
              <div className="ev-brand-dot" aria-hidden="true">
                AI
              </div>
              <div>
                <div className="ev-brand-title">MediSync Clinical AI</div>
                <div className="ev-brand-sub">SMART Side-Panel · FHIR + OCR</div>
              </div>
            </div>
            <button
              type="button"
              className="ev-icon-btn"
              onClick={() => setSidebarOpen(false)}
              aria-label="Collapse clinical AI sidebar"
            >
              Hide
            </button>
          </div>

          <div className="ev-patient-strip">
            <div className="ev-patient-row">
              <span className="ev-patient-name" data-testid="sidebar-patient-name">
                {activeSpecialtySnapshot
                  ? activeSpecialtySnapshot.patient.name
                  : activeContext.displayName}
              </span>
              <span className="ev-route-pill">
                FHIR → {activeContext.targetLabel}
              </span>
            </div>
            <div className="ev-patient-meta">
              {activeSpecialtySnapshot ? (
                <>
                  {activeSpecialtySnapshot.patient.age}
                  {activeSpecialtySnapshot.patient.sex} · MRN {activeSpecialtySnapshot.patient.mrn} ·{" "}
                  {activeSpecialtySnapshot.patient.presentation} ·{" "}
                  {activeSpecialtySnapshot.sources.map((x) => x.sourceEhr).join(" + ")}
                </>
              ) : (
                <>
                  MRN {activeContext.mrn} · DOB {activeContext.birthDate ?? "—"} ·{" "}
                  {activeContext.gender ?? "—"} · {activeContext.items.length} FHIR
                  {ocrDoc ? ` + ${ocrDoc.extractedItems.length} OCR` : ""}
                </>
              )}
            </div>
          </div>

          <div className="ev-tabs" role="tablist" aria-label="Sidebar sections">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "chat"}
              className={`ev-tab ${activeTab === "chat" ? "active" : ""}`}
              onClick={() => setActiveTab("chat")}
            >
              Chat
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "docs"}
              className={`ev-tab ${activeTab === "docs" ? "active" : ""}`}
              onClick={() => setActiveTab("docs")}
            >
              Docs
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "conflicts"}
              className={`ev-tab ${activeTab === "conflicts" ? "active" : ""}`}
              onClick={() => setActiveTab("conflicts")}
            >
              Alerts
              {conflicts.length > 0 && <span className="ev-tab-count">{conflicts.length}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "note"}
              className={`ev-tab ${activeTab === "note" ? "active" : ""}`}
              onClick={() => {
                if (!noteText) handleDraftNote("transfer");
                else setActiveTab("note");
              }}
            >
              Note
            </button>
          </div>

          {activeTab === "chat" && (
            <div className="ev-suggested" aria-label="Suggested questions" data-testid="suggested-questions">
              <div className="ev-suggested-label">Suggested questions</div>
              <div className="ev-suggested-chips">
                {SUGGESTED_QUESTIONS[activeSpecialty ?? "chart"].map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={chatBusy}
                    className="ev-chip ev-suggested-chip"
                    data-testid="suggested-question"
                    onClick={() => void sendQuestion(q, "free_text", activeSpecialty)}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="ev-chips" aria-label="Quick clinical summary chips">
            {activeSpecialty && (() => {
              const chip = SPECIALTY_CHIPS[activeSpecialty];
              return (
                <button
                  type="button"
                  disabled={chatBusy}
                  className="ev-chip cps-chip"
                  data-testid={chip.testId}
                  onClick={() => void sendQuestion(chip.prompt, chip.action, activeSpecialty)}
                >
                  {chip.label}
                </button>
              );
            })()}
            {QUICK_CHIPS.map((chip) => (
              <button
                key={chip.action}
                type="button"
                disabled={chatBusy}
                className={`ev-chip ${chip.alert && criticalCount > 0 ? "alert-chip" : ""}`}
                onClick={() =>
                  void sendQuestion(chip.prompt, chip.action, activeSpecialty)
                }
              >
                {chip.label}
              </button>
            ))}
          </div>

          <div className="ev-body">
            {activeTab === "chat" && (
              <>
                {messages.map((m) => (
                  <div
                    key={m.id}
                    className={`ev-msg ${m.role === "user" ? "ev-msg-user" : "ev-msg-ai"}`}
                  >
                    {m.view ? (
                      <ProviderAnswer
                        view={m.view}
                        activeItemId={activeItemId ?? snapshotVerifyId}
                        onCite={openProvenance}
                      />
                    ) : (
                      <div className={m.streaming ? "ev-stream-live" : undefined} data-streaming={m.streaming ? "true" : undefined}>
                        {m.text}
                        {m.streaming && <span className="ev-stream-caret" aria-hidden="true" />}
                      </div>
                    )}
                    {!m.view && m.bullets && m.bullets.length > 0 && (
                      <ul className="ev-bullets">
                        {m.bullets.map((b, idx) => (
                          <li key={idx} className="ev-bullet-li">
                            <span>{b.text}</span>
                            {b.citations.length > 0 && (
                              <div className="ev-bullet-cites">
                                {b.citations.map((c) => (
                                  <button
                                    key={c.itemId}
                                    type="button"
                                    className={`cw-cite-pill ${c.itemId.startsWith("ocr-") || c.itemId.startsWith("snap-ocr-") ? "ocr-pill" : ""} ${(activeItemId === c.itemId || snapshotVerifyId === c.itemId) ? "active" : ""}`}
                                    onClick={() => openProvenance(c.itemId)}
                                  >
                                    [{c.label}]
                                  </button>
                                ))}
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
                {chatBusy && (
                  <div className="ev-msg ev-msg-ai ev-msg-muted">
                    Synthesizing grounded answer with FHIR &amp; OCR citations…
                  </div>
                )}
              </>
            )}

            {activeTab === "docs" && (
              <div className="cw-stack-sm">
                {!ocrDoc ? (
                  <div className="ev-msg ev-msg-ai">
                    <p>No scanned document loaded for {activeContext.displayName}.</p>
                    <button
                      type="button"
                      className="cw-btn cw-btn-primary"
                      disabled={ocrBusy}
                      onClick={() => void loadSampleOcr()}
                    >
                      Load Sample Scanned Discharge Summary
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="ev-msg ev-msg-ai">
                      <strong className="mono cw-text-xs">
                        {ocrDoc.filename}
                      </strong>
                      <span className="cw-muted-xs">
                        {ocrDoc.extractedItems.length} structured clinical facts extracted via{" "}
                        {ocrDoc.method}. Click any pill to highlight the exact OCR line.
                      </span>
                      <div className="ev-bullet-cites">
                        {ocrDoc.extractedItems.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className={`cw-cite-pill ocr-pill ${activeItemId === item.id ? "active" : ""}`}
                            onClick={() => openProvenance(item.id)}
                          >
                            {item.citationLabel}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {activeTab === "conflicts" && (
              <div className="cw-conflict-list">
                {conflicts.length === 0 ? (
                  <div className="ev-msg ev-msg-ai">No conflicts detected for this chart.</div>
                ) : (
                  conflicts.map((c) => (
                    <article key={c.id} className={`cw-conflict-item sev-${c.severity}`}>
                      <div className="cw-conflict-top">
                        <span className="cw-conflict-title">{c.title}</span>
                        <span className={`cw-sev-badge ${c.severity}`}>{c.severity}</span>
                      </div>
                      <p className="cw-conflict-detail">{c.detail}</p>
                      <div className="ev-bullet-cites">
                        {c.citations.map((cite) => (
                          <button
                            key={cite.id}
                            type="button"
                            className={`cw-cite-pill ${cite.id.startsWith("ocr-") ? "ocr-pill" : ""} ${activeItemId === cite.id ? "active" : ""}`}
                            onClick={() => openProvenance(cite.id)}
                          >
                            [{cite.label}]
                          </button>
                        ))}
                      </div>
                    </article>
                  ))
                )}
              </div>
            )}

            {activeTab === "note" && (
              <div className="ev-note-wrap">
                <div className="cw-row-wrap">
                  <button
                    type="button"
                    className={`cw-btn ${noteFormat === "transfer" ? "cw-btn-primary" : ""}`}
                    onClick={() => handleDraftNote("transfer")}
                  >
                    Transfer Summary
                  </button>
                  <button
                    type="button"
                    className={`cw-btn ${noteFormat === "soap" ? "cw-btn-primary" : ""}`}
                    onClick={() => handleDraftNote("soap")}
                  >
                    SOAP Handoff
                  </button>
                </div>

                <textarea
                  aria-label="Editable clinician transfer or SOAP note"
                  className="ev-note-textarea"
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                />

                <button
                  type="button"
                  className="cw-btn cw-btn-primary"
                  disabled={noteBusy || !noteText.trim()}
                  onClick={() => void handleAttachNote()}
                  data-testid="attach-fhir-note"
                >
                  {noteBusy
                    ? "Packaging FHIR DocumentReference…"
                    : "Attach as FHIR DocumentReference"}
                </button>

                {attachedNote && (
                  <div className="ev-note-confirm" data-testid="note-attached-banner">
                    <strong>Attached to transfer bundle</strong>
                    <span className="mono">
                      DocumentReference/{attachedNote.docId} (LOINC {attachedNote.loincCode})
                    </span>
                    <span className="mono">SHA-256: {attachedNote.sha256.slice(0, 16)}…</span>
                  </div>
                )}
              </div>
            )}
          </div>

          <form
            className="ev-composer"
            onSubmit={(e) => {
              e.preventDefault();
              void sendQuestion(inputText, "free_text", activeSpecialty);
            }}
          >
            <div className="ev-input-row">
              <input
                type="text"
                className="ev-input"
                placeholder="Ask across FHIR chart + scanned PDF…"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                disabled={chatBusy}
                aria-label="Ask clinical AI sidebar"
              />
              <button
                type="submit"
                className="cw-btn cw-btn-primary"
                disabled={chatBusy || !inputText.trim()}
              >
                Ask
              </button>
            </div>
            <div className="ev-footer">
              <span className="ev-model-badge" data-testid="model-badge">
                <span className="ev-model-dot" aria-hidden="true" />
                {providerLabel}
              </span>
              <span>Synthetic data only</span>
            </div>
          </form>
        </aside>
      )}
    </div>
  );
}
