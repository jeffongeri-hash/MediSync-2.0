"use client";

// Cross-EHR Chest Pain Instant Clinical Snapshot — visual tiles with source-EHR badges
// and click-to-verify FHIR R4 / OCR provenance. Synthetic data only.
import React from "react";
import type {
  ClinicalSnapshot,
  LabTile,
  ReportTile,
  SnapshotEvidence,
  SourceEhr,
} from "@/lib/clinical-snapshot";
import "./chest-pain-snapshot.css";
import { formatDisplayName } from "@/lib/display-name";

export function sourceEhrClass(ehr: SourceEhr): string {
  switch (ehr) {
    case "Epic":
      return "src-epic";
    case "Oracle Health (Cerner)":
      return "src-cerner";
    case "eClinicalWorks":
      return "src-ecw";
    case "Veradigm":
      return "src-veradigm";
    case "OpenEMR":
      return "src-openemr";
    case "OpenMRS":
      return "src-openmrs";
    default:
      return "src-ocr";
  }
}

export function SourceEhrBadge({ ehr, detail }: { ehr: SourceEhr; detail?: string }) {
  return (
    <span className={"cps-src " + sourceEhrClass(ehr)} data-testid="source-ehr-badge">
      <span className="cps-src-dot" aria-hidden="true" />
      {ehr}
      {detail ? <span className="cps-src-detail"> · {detail}</span> : null}
    </span>
  );
}

function VerifyButton({
  evidence,
  activeId,
  onVerify,
}: {
  evidence: SnapshotEvidence | undefined;
  activeId: string | null;
  onVerify: (id: string) => void;
}) {
  if (!evidence) return null;
  const active = activeId === evidence.id;
  return (
    <button
      type="button"
      className={"cps-verify" + (active ? " active" : "")}
      onClick={() => onVerify(evidence.id)}
      data-testid="verify-source"
      aria-pressed={active}
    >
      {active ? "✓ Source shown" : "Verify Source"}
    </button>
  );
}

function TileFooter({
  evidence,
  activeId,
  onVerify,
}: {
  evidence: SnapshotEvidence | undefined;
  activeId: string | null;
  onVerify: (id: string) => void;
}) {
  if (!evidence) return null;
  return (
    <div className="cps-tile-foot">
      <SourceEhrBadge ehr={evidence.sourceEhr} detail={evidence.sourceDetail} />
      <VerifyButton evidence={evidence} activeId={activeId} onVerify={onVerify} />
    </div>
  );
}

function flagLabel(flag: string): string {
  return flag === "high" ? "↑ HIGH" : flag === "low" ? "↓ LOW" : flag === "abnormal" ? "ABNORMAL" : "Normal";
}

function LabTileCard({
  tile,
  index,
  activeId,
  onVerify,
}: {
  tile: LabTile;
  index: number;
  activeId: string | null;
  onVerify: (id: string) => void;
}) {
  const latest = tile.latest;
  const abnormal = latest ? latest.flag !== "normal" : false;
  return (
    <article
      className={"cps-tile" + (abnormal ? " cps-tile-alert" : "")}
      data-testid={"snapshot-tile-" + tile.domain}
      aria-label={tile.title}
    >
      <header className="cps-tile-head">
        <span className="cps-tile-index">{index}</span>
        <h3 className="cps-tile-title">{tile.title}</h3>
        <span className="cps-loinc mono">LOINC {tile.loinc}</span>
      </header>
      {latest ? (
        <>
          <div className="cps-lab-main">
            <span className="cps-assay">{tile.assayLabel}</span>
            <span className={"cps-big" + (abnormal ? " flag-" + latest.flag : "")}>
              {latest.display}
            </span>
            <span className={"cps-flag flag-" + latest.flag}>{flagLabel(latest.flag)}</span>
          </div>
          {latest.referenceText && <div className="cps-ref">Reference {latest.referenceText}</div>}
          {tile.previous && (
            <div className="cps-trend-row">
              {tile.trendLabel && (
                <span className={"cps-trend trend-" + (tile.trend ?? "stable")}>{tile.trendLabel}</span>
              )}
              <span className="cps-prev">
                prev <strong>{tile.previous.display}</strong> {tile.intervalText}
              </span>
              {tile.deltaText && <span className="cps-delta">{tile.deltaText}</span>}
            </div>
          )}
          {tile.previous && (
            <button
              type="button"
              className={"cps-prev-link" + (activeId === tile.previous.evidence.id ? " active" : "")}
              onClick={() => onVerify(tile.previous!.evidence.id)}
            >
              Verify previous result
            </button>
          )}
        </>
      ) : (
        <p className="cps-empty">No result found across connected sources.</p>
      )}
      <TileFooter evidence={latest?.evidence} activeId={activeId} onVerify={onVerify} />
    </article>
  );
}

function ReportTileCard({
  tile,
  index,
  activeId,
  onVerify,
}: {
  tile: ReportTile;
  index: number;
  activeId: string | null;
  onVerify: (id: string) => void;
}) {
  const ev = tile.evidence[0];
  const isEcho = tile.domain === "echocardiogram";
  return (
    <article className="cps-tile" data-testid={"snapshot-tile-" + tile.domain} aria-label={tile.title}>
      <header className="cps-tile-head">
        <span className="cps-tile-index">{index}</span>
        <h3 className="cps-tile-title">{tile.title}</h3>
        {tile.relativeText && <span className="cps-when">{tile.relativeText}</span>}
      </header>
      <div className="cps-report-main">
        <span className={"cps-big" + (isEcho ? " cps-ef" : " cps-cath")}>{tile.headline}</span>
        {tile.headlineSub && <span className="cps-sub">{tile.headlineSub}</span>}
      </div>
      {tile.date && <div className="cps-ref">Study date {tile.date}</div>}
      <ul className="cps-findings">
        {tile.findings.map((f) => (
          <li key={f.text} className={f.highlight ? "hl" : ""}>
            {f.text}
          </li>
        ))}
      </ul>
      <TileFooter evidence={ev} activeId={activeId} onVerify={onVerify} />
    </article>
  );
}

export function ChestPainSnapshotPanel({
  snapshot,
  activeId,
  onVerify,
}: {
  snapshot: ClinicalSnapshot;
  activeId: string | null;
  onVerify: (id: string) => void;
}) {
  const s = snapshot;
  const p = s.patient;
  return (
    <section className="cps" aria-labelledby="cps-heading" data-testid="chest-pain-snapshot">
      <div className="cps-head">
        <div>
          <span className="cps-eyebrow">Cross-EHR Instant Clinical Snapshot · FHIR R4 + OCR</span>
          <h2 id="cps-heading">Chest Pain Instant Workup</h2>
        </div>
        <div className="cps-patient" data-testid="snapshot-patient">
          <span className="cps-patient-name">{formatDisplayName(p.name)}</span>
          <span className="cps-patient-meta">
            {p.age}
            {p.sex} · MRN {p.mrn} · {p.presentation}
          </span>
        </div>
      </div>

      <div className="cps-sources" aria-label="Records pulled from">
        <span className="cps-sources-label">Longitudinal records pulled from</span>
        {s.sources.map((src) => (
          <SourceEhrBadge key={src.sourceEhr} ehr={src.sourceEhr} detail={src.details.join(", ")} />
        ))}
      </div>

      <div className="cps-grid">
        <LabTileCard tile={s.troponin} index={1} activeId={activeId} onVerify={onVerify} />
        <LabTileCard tile={s.ntProbnp} index={2} activeId={activeId} onVerify={onVerify} />
        <ReportTileCard tile={s.echocardiogram} index={3} activeId={activeId} onVerify={onVerify} />
        <ReportTileCard tile={s.cardiacCath} index={4} activeId={activeId} onVerify={onVerify} />

        <article className="cps-tile" data-testid="snapshot-tile-surgeries" aria-label="Prior Surgeries & Procedures">
          <header className="cps-tile-head">
            <span className="cps-tile-index">5</span>
            <h3 className="cps-tile-title">Prior Surgeries &amp; Procedures</h3>
            <span className="cps-when">{s.surgeries.length} on record</span>
          </header>
          <ol className="cps-surg-list">
            {s.surgeries.map((x) => (
              <li key={x.id} className={"cps-surg" + (x.cardiac ? " cardiac" : "")}>
                <div className="cps-surg-main">
                  <span className="cps-surg-name">{x.name}</span>
                  <span className="cps-surg-date">
                    {x.date.length === 4 ? x.date : x.date.slice(0, 7)}
                    {x.relativeText ? " · " + x.relativeText : ""}
                  </span>
                </div>
                <div className="cps-tile-foot">
                  <SourceEhrBadge ehr={x.evidence.sourceEhr} />
                  <VerifyButton evidence={x.evidence} activeId={activeId} onVerify={onVerify} />
                </div>
              </li>
            ))}
          </ol>
        </article>

        <article
          className="cps-tile cps-safety"
          data-testid="snapshot-tile-blood-thinners"
          aria-label="Active Blood Thinners"
        >
          <header className="cps-tile-head">
            <span className="cps-tile-index">6</span>
            <h3 className="cps-tile-title">Active Blood Thinners</h3>
            <span className="cps-when">Anticoagulants / Antiplatelets</span>
          </header>
          {s.bloodThinnerSafety && (
            <div className={"cps-safety-banner sev-" + s.bloodThinnerSafety.level} data-testid="blood-thinner-warning">
              <span aria-hidden="true">⚠️</span>
              <span>{s.bloodThinnerSafety.text}</span>
            </div>
          )}
          <ul className="cps-bt-list">
            {s.bloodThinners.map((b) => (
              <li key={b.id} className={"cps-bt class-" + b.drugClass.toLowerCase()}>
                <div className="cps-bt-main">
                  <span className="cps-bt-name">
                    {b.name} <span className="cps-bt-sig">{b.sig}</span>
                  </span>
                  <span className="cps-bt-class">{b.classLabel}</span>
                </div>
                <div className="cps-bt-meta">
                  {b.indication && <span>{b.indication}</span>}
                  {b.lastFilledText && <span> · {b.lastFilledText}</span>}
                </div>
                {b.warning && <div className="cps-bt-warning">⚠️ {b.warning}</div>}
                <div className="cps-tile-foot">
                  <SourceEhrBadge ehr={b.evidence.sourceEhr} detail={b.evidence.sourceDetail} />
                  <VerifyButton evidence={b.evidence} activeId={activeId} onVerify={onVerify} />
                </div>
              </li>
            ))}
          </ul>
        </article>
      </div>

      <div className="cps-compat" data-testid="source-ehr-compatibility">
        <div className="cps-compat-head">
          <strong>Source EHR Compatibility</strong>
          <span>
            The same FHIR R4 + SMART-on-FHIR snapshot queries (Observation · DiagnosticReport · Procedure ·
            MedicationRequest) run across each EHR; outside faxes come in through OCR.
          </span>
        </div>
        <div className="cps-compat-list">
          {s.compatibility.map((c) => (
            <div key={c.sourceEhr} className="cps-compat-item">
              <SourceEhrBadge ehr={c.sourceEhr} />
              <span className="cps-compat-access">{c.access}</span>
              <span className="cps-compat-status">✓ {c.status}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
