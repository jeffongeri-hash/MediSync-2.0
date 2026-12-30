"use client";

import { useEffect, useRef, useState } from "react";
import { CheckGlyph, RollingCounter, useFlipLayout } from "../motion-primitives";
import { ChartDuotoneIcon, ShieldDuotoneIcon, SidebarDuotoneIcon, TransferDuotoneIcon } from "../site-icons";
import { PageStack, useAutoVerify } from "./workspace-parts";
import { DEFAULT_FLOW, TransferFlow, useInViewOnce, useTransferFlow, type FlowResource } from "../transfer-flow";
import { formatDisplayName } from "@/lib/display-name";

export type TransferDirection = "epic-to-cerner" | "cerner-to-epic";
type TransferState = "idle" | "running" | "verified";
type FaxState = "idle" | "uploading" | "verified";
type FaxPct = 0 | 20 | 45 | 72 | 92 | 100;
type StepId = 0 | 1 | 2 | 3;

type PipelineProps = {
  patientName: string;
  patientMrn: string;
  resourceCount: number;
  biomarkerLabel: string;
  onIdentityGateTriggered?: (quarantined: boolean) => void;
  /** Changes when the chart changes; resets the pipeline without remounting it. */
  chartKey?: string;
  resources?: FlowResource[];
  tone?: "primary" | "quiet";
};

const DIR_META: Record<
  TransferDirection,
  {
    label: string;
    sourceEhr: string;
    destEhr: string;
    destShort: string;
    pullNote: string;
    readyNote: string;
  }
> = {
  "epic-to-cerner": {
    label: "Epic → Cerner",
    sourceEhr: "Epic Hyperspace",
    destEhr: "Oracle Health (Cerner)",
    destShort: "Cerner",
    pullNote: "Pulled outbound SMART on FHIR R4 bundle + 6-page cardiology referral fax.",
    readyNote:
      "Verified FHIR R4 bundle written to Oracle Health (Cerner); Pinned Safety Panel & Cited Sidebar live.",
  },
  "cerner-to-epic": {
    label: "Cerner → Epic",
    sourceEhr: "Oracle Health (Cerner)",
    destEhr: "Epic Hyperspace",
    destShort: "Epic",
    pullNote: "Pulled outbound FHIR R4 MedicationRequest + 6-page outside cardiology referral packet.",
    readyNote:
      "Verified FHIR R4 bundle written to Epic Hyperspace; Pinned Safety Panel & Cited Sidebar live.",
  },
};

function FaxDocIcon({ state }: { state: FaxState }) {
  return (
    <span className="fax-pill-icon wk-fax-icon" data-state={state} aria-hidden="true">
      {state === "verified" ? <CheckGlyph animated /> : <ChartDuotoneIcon />}
    </span>
  );
}

export function TransferPipeline({
  patientName,
  patientMrn,
  resourceCount,
  biomarkerLabel,
  onIdentityGateTriggered,
  chartKey = "",
  resources = DEFAULT_FLOW,
  tone = "primary",
}: PipelineProps) {
  const [pagesVerified, setPagesVerified] = useState(false);
  const [direction, setDirection] = useState<TransferDirection>("epic-to-cerner");
  const [completedStep, setCompletedStep] = useState<StepId>(3);
  const [selectedStep, setSelectedStep] = useState<StepId>(1);
  const [transferState, setTransferState] = useState<TransferState>("idle");
  const [faxState, setFaxState] = useState<FaxState>("idle");
  const [faxPct, setFaxPct] = useState<FaxPct>(0);
  const [faxFileName, setFaxFileName] = useState<string>("cardiology_referral_6pg.pdf");
  const [isDragging, setIsDragging] = useState(false);

  const timersRef = useRef<number[]>([]);
  const faxTimersRef = useRef<number[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      for (const id of timersRef.current) window.clearTimeout(id);
      for (const id of faxTimersRef.current) window.clearTimeout(id);
    };
  }, []);

  const [seenChart, setSeenChart] = useState(chartKey);
  if (seenChart !== chartKey) {
    setSeenChart(chartKey);
    setCompletedStep(3);
    setSelectedStep(1);
    setTransferState("idle");
    setFaxState("idle");
    setFaxPct(0);
    setPagesVerified(false);
  }
  useEffect(() => {
    for (const id of timersRef.current) window.clearTimeout(id);
    for (const id of faxTimersRef.current) window.clearTimeout(id);
    timersRef.current = [];
    faxTimersRef.current = [];
  }, [chartKey]);

  function clearTimers() {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
  }

  function clearFaxTimers() {
    for (const id of faxTimersRef.current) window.clearTimeout(id);
    faxTimersRef.current = [];
  }

  const flow = useTransferFlow((s) => {
    setCompletedStep(s);
    setSelectedStep(s);
    if (s === 0) {
      setTransferState("running");
      setPagesVerified(false);
    }
    if (s >= 1) {
      setPagesVerified(true);
      onIdentityGateTriggered?.(true);
    }
    if (s === 3) setTransferState("verified");
  });
  const flowRef = useInViewOnce<HTMLDivElement>(() => flow.start(), true, 0.3);
  const [showDetail, setShowDetail] = useState(false);
  const { jump } = flow;
  const lastChart = useRef(chartKey);
  useEffect(() => {
    if (lastChart.current === chartKey) return;
    lastChart.current = chartKey;
    jump(3);
  }, [chartKey, jump]);

  function handleDirectionChange(dir: TransferDirection) {
    clearTimers();
    setDirection(dir);
    flow.start();
  }

  function runTransfer() {
    clearTimers();
    flow.start();
  }

  function runFaxVerification(fileName = "cardiology_referral_6pg.pdf") {
    clearFaxTimers();
    setFaxFileName(fileName);
    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reduceMotion) {
      setFaxPct(100);
      setFaxState("verified");
      setPagesVerified(true);
      setSelectedStep(1);
      onIdentityGateTriggered?.(true);
      return;
    }

    setFaxState("uploading");
    setPagesVerified(false);
    setSelectedStep(1);
    setFaxPct(20);

    const stages: [FaxPct, number][] = [
      [45, 240],
      [72, 520],
      [92, 820],
      [100, 1080],
    ];
    for (const [pct, delay] of stages) {
      const id = window.setTimeout(() => {
        setFaxPct(pct);
        if (pct === 100) {
          setFaxState("verified");
          setPagesVerified(true);
          setSelectedStep(1);
          onIdentityGateTriggered?.(true);
        }
      }, delay);
      faxTimersRef.current.push(id);
    }
  }

  const flipRef = useFlipLayout<HTMLDivElement>(chartKey + direction + selectedStep);
  const pagesRef = useAutoVerify(() => {
    if (faxState !== "uploading" && transferState !== "running") setPagesVerified(true);
  }, chartKey + selectedStep);
  const running = transferState === "running";
  const meta = DIR_META[direction];
  const displayResourceCount = resourceCount > 0 ? resourceCount : 310;

  const steps: { id: StepId; label: string; meta: string; warn?: boolean }[] = [
    { id: 0, label: "Source EHR Pull", meta: `${displayResourceCount} FHIR + 6p fax` },
    { id: 1, label: "Identity Gate", meta: "5/6 matched · p.4 blocked", warn: true },
    { id: 2, label: "FHIR R4 Normalize", meta: "LOINC & RxNorm coded" },
    { id: 3, label: "Destination Ready", meta: meta.destShort + " live" },
  ];

  const meters = [
    { label: "Labs (LOINC)", pct: 100, note: biomarkerLabel },
    { label: "Medications (RxNorm)", pct: 98, note: "Active sigs & anticoagulants" },
    { label: "Allergies", pct: 100, note: "Severity & reaction verified" },
    { label: "Code Status", pct: 100, note: "Deterministic hard-route ready" },
  ];

  return (
    <div
      ref={flipRef}
      className="hp-card tp-card"
      role="region"
      aria-labelledby="transfer-pipeline-h"
      data-testid="transfer-pipeline"
    >
      <div className="hp-card-head">
        <div className="ws-head-copy">
          <div className="hp-card-title-row">
            <TransferDuotoneIcon />
            <h2 id="transfer-pipeline-h" className="hp-card-title">
              Epic ↔ Oracle Health (Cerner) Record Transfer
            </h2>
          </div>
          <p className="ws-sub">
            {meta.sourceEhr} → {meta.destEhr} · Patient {formatDisplayName(patientName)} ({patientMrn}) ·{" "}
            <RollingCounter value={String(displayResourceCount)} /> FHIR resources
          </p>
        </div>
        <span
          key={transferState + direction}
          className={`hp-status-pill ${running ? "hp-status-caution" : "hp-status-verified"} ms-badge-in`}
          data-testid="transfer-result-chip"
        >
          <span className={`hp-dot ${running ? "hp-dot-amber" : "hp-dot-green"}`} aria-hidden="true" />
          {running
            ? "Transferring…"
            : transferState === "verified"
              ? `Verified in ${meta.destShort}`
              : "FHIR R4 Verified"}
        </span>
      </div>

      <div className="tp-controls">
        <div
          className="ht-toggle ht-toggle-spring"
          role="tablist"
          aria-label="EHR transfer direction"
          data-active-index={direction === "epic-to-cerner" ? "0" : "1"}
        >
          <span className="ms-seg-thumb" aria-hidden="true" />
          {(["epic-to-cerner", "cerner-to-epic"] as const).map((dir) => (
            <button
              key={dir}
              type="button"
              role="tab"
              aria-selected={direction === dir}
              className={direction === dir ? "ht-toggle-btn ht-toggle-btn-active" : "ht-toggle-btn"}
              onClick={() => handleDirectionChange(dir)}
              data-testid={`dir-tab-${dir}`}
            >
              {DIR_META[dir].label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="tp-run-btn-morph"
          data-state={transferState}
          data-tone={tone}
          onClick={runTransfer}
          disabled={running}
          data-testid="run-transfer-btn"
        >
          {transferState === "running" && (
            <>
              <span className="tp-btn-spinner" aria-hidden="true" />
              <span key={`run-${completedStep}`} className="tp-btn-label">
                Transferring 0{completedStep + 1}/04…
              </span>
            </>
          )}
          {transferState === "verified" && (
            <>
              <CheckGlyph animated />
              <span key="verified" className="tp-btn-label">
                Verified in {meta.destShort}
              </span>
            </>
          )}
          {transferState === "idle" && (
            <span key={`idle-${direction}`} className="tp-btn-label">
              Run Transfer ({meta.label})
            </span>
          )}
        </button>
      </div>

      <div ref={flowRef}>
        <TransferFlow direction={direction} stage={flow.stage} run={flow.run} resources={resources} total={displayResourceCount} />
      </div>

      {/* Morphing Referral-Fax PDF Upload & Identity Verification Pill */}
      <div
        className="fax-pill"
        data-state={faxState}
        data-drag={isDragging ? "true" : "false"}
        data-testid="fax-upload-pill"
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          const dropped = e.dataTransfer.files?.[0];
          runFaxVerification(dropped?.name || "referral_fax_6pg.pdf");
        }}
      >
        <div className="fax-pill-progress-bg" aria-hidden="true">
          <div className="fax-pill-progress-fill" data-pct={String(faxPct)} />
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,application/pdf"
          className="sr-only"
          aria-label="Upload referral PDF"
          onChange={(e) => {
            const picked = e.target.files?.[0];
            if (picked) runFaxVerification(picked.name);
            e.target.value = "";
          }}
        />

        <div className="fax-pill-main">
          <FaxDocIcon state={faxState} />
          <div className="fax-pill-copy">
            {faxState === "idle" && (
              <>
                <span className="fax-pill-title">
                  Drop referral PDF or run 6-page sample fax
                </span>
                <span className="fax-pill-sub">
                  Page-level MRN &amp; DOB identity gate runs before clinical AI
                </span>
              </>
            )}
            {faxState === "uploading" && (
              <>
                <span className="fax-pill-title">Scanning {faxFileName}…</span>
                <span className="fax-pill-sub">
                  Verifying patient MRN ({patientMrn}) &amp; DOB across 6 pages
                </span>
              </>
            )}
            {faxState === "verified" && (
              <>
                <span className="fax-pill-title">
                  5/6 pages verified · Page 4 blocked
                </span>
                <span className="fax-pill-sub">
                  {faxFileName} · Page 4 MRN 849298 / DOB mismatch quarantined
                </span>
              </>
            )}
          </div>
        </div>

        <div className="fax-pill-actions">
          {faxState === "uploading" ? (
            <span className="fax-pill-pct" role="status" aria-live="polite">
              <RollingCounter value={`${faxPct}%`} />
            </span>
          ) : faxState === "verified" ? (
            <button
              type="button"
              className="fax-pill-btn"
              onClick={() => runFaxVerification(faxFileName)}
              data-testid="fax-rescan-btn"
            >
              Re-scan fax
            </button>
          ) : (
            <>
              <button
                type="button"
                className="fax-pill-upload-link"
                onClick={() => fileInputRef.current?.click()}
              >
                Choose PDF
              </button>
              <button
                type="button"
                className="fax-pill-btn"
                onClick={() => runFaxVerification("cardiology_referral_6pg.pdf")}
                data-testid="fax-sample-btn"
              >
                Run 6-page sample
              </button>
            </>
          )}
        </div>
      </div>

      <ol
        className="tp-steps tp-steps-spring"
        aria-label="Transfer pipeline stages"
        data-selected-step={String(selectedStep)}
      >
        <li className="tp-step-slider" aria-hidden="true" />
        {steps.map((s) => {
          const isDone = completedStep >= s.id;
          const isCurrent = running && completedStep === s.id;
          const stateClass = isCurrent
            ? "tp-step-running"
            : isDone
              ? s.warn
                ? "tp-step-warn"
                : "tp-step-done"
              : "";
          return (
            <li key={s.id} className="tp-step-item">
              <button
                type="button"
                className={`tp-step ${stateClass} ${selectedStep === s.id ? "tp-step-active" : ""}`}
                onClick={() => {
                  setSelectedStep(s.id);
                  setShowDetail(true);
                }}
                aria-current={selectedStep === s.id ? "step" : undefined}
                data-testid={`tp-step-${s.id}`}
              >
                <span className="tp-step-top">
                  <span className="tp-step-num">0{s.id + 1}</span>
                  <span className="tp-step-dot" aria-hidden="true" />
                </span>
                <span className="tp-step-label">{s.label}</span>
                <span className="tp-step-meta">{s.meta}</span>
              </button>
            </li>
          );
        })}
      </ol>

      <div className="tp-detail" aria-live="polite" data-testid="transfer-stage-detail" data-flip="tp-detail" hidden={!showDetail && faxState === "idle"}>
        {selectedStep === 0 && (
          <>
            <div className="tp-detail-head">
              <div className="tp-detail-title">
                <TransferDuotoneIcon />
                <span>1. Source EHR Pull — {meta.sourceEhr}</span>
              </div>
              <span className="wk-label">SMART on FHIR R4</span>
            </div>
            <p className="tp-detail-copy">
              {meta.pullNote} Every source bundle and PDF page is hashed with SHA-256 and logged in
              the append-only audit trail before normalization begins.
            </p>
          </>
        )}

        {selectedStep === 1 && (
          <>
            <div className="tp-detail-head">
              <div className="tp-detail-title">
                <ShieldDuotoneIcon />
                <span>2. Page-Level Identity Gate</span>
              </div>
              <span className="hp-status-pill hp-status-blocked">
                <span className="hp-dot hp-dot-red" aria-hidden="true" />
                Page 4 Quarantined
              </span>
            </div>
            <p className="tp-detail-copy">
              5 of 6 referral fax pages matched {formatDisplayName(patientName)} ({patientMrn}). Page 4 failed MRN and
              DOB verification and was stripped deterministically before reaching the clinical AI.
            </p>
            <div ref={pagesRef}>
              <PageStack verified={pagesVerified} />
            </div>
            <div className="tp-mismatch-box">
              <span className="tp-mismatch-k">
                Quarantined Page 4 — Never Sent to Clinical AI
              </span>
              <span className="tp-mismatch-v">
                Active chart: {formatDisplayName(patientName)} · {patientMrn} | Page 4 header: DOB 1961-03-22 · MRN
                849298 (wrong-patient referral page blocked).
              </span>
            </div>
          </>
        )}

        {selectedStep === 2 && (
          <>
            <div className="tp-detail-head">
              <div className="tp-detail-title">
                <ChartDuotoneIcon />
                <span>3. FHIR R4 Normalization &amp; Reconciliation</span>
              </div>
              <span className="wk-label">US Core 6.1.0</span>
            </div>
            <div className="tp-meters">
              {meters.map((m) => (
                <div key={m.label} className="tp-meter">
                  <div className="tp-meter-top">
                    <span className="tp-meter-label">{m.label}</span>
                    <span className="tp-meter-val">
                      <RollingCounter value={`${m.pct}%`} />
                    </span>
                  </div>
                  <div
                    className="tp-meter-track"
                    role="progressbar"
                    aria-label={`${m.label} completeness`}
                    aria-valuenow={m.pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div className={`tp-meter-fill tp-meter-fill-${m.pct}`} />
                  </div>
                  <span className="tp-meter-note">{m.note}</span>
                </div>
              ))}
            </div>
          </>
        )}

        {selectedStep === 3 && (
          <>
            <div className="tp-detail-head">
              <div className="tp-detail-title">
                <SidebarDuotoneIcon />
                <span>4. Destination EHR Ready — {meta.destEhr}</span>
              </div>
              <span className="hp-status-pill hp-status-verified">
                <span className="hp-dot hp-dot-green" aria-hidden="true" />
                Live in Sidebar
              </span>
            </div>
            <p className="tp-detail-copy">
              {meta.readyNote} Clinicians immediately see the pinned Safety Panel and can ask cited
              questions across both EHRs with zero copy-paste.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
