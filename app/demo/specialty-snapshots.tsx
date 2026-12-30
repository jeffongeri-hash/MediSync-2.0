"use client";

// Specialty Cross-EHR Instant Clinical Snapshot panels:
//   - Elderly Fall (Geriatrics / ED)
//   - OB/GYN
//   - Pediatrics
// Synthetic data only — zero real PHI.
import React from "react";
import type {
  CompatibilityEntry,
  ElderlyFallSnapshot,
  ObgynSnapshot,
  PediatricsSnapshot,
  SnapshotEvidence,
  SourceEhr,
} from "@/lib/clinical-snapshot";
import { SourceEhrBadge } from "./chest-pain-snapshot";
import { formatDisplayName } from "@/lib/display-name";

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

function CompatibilityFooter({ compatibility }: { compatibility: CompatibilityEntry[] }) {
  return (
    <div className="cps-compat" data-testid="source-ehr-compatibility">
      <div className="cps-compat-head">
        <strong>Source EHR Compatibility</strong>
        <span>
          Standard FHIR R4 + SMART-on-FHIR snapshot queries run across Epic, Cerner, eCW, Veradigm,
          OpenEMR, and OpenMRS; outside notes and faxes enter via OCR.
        </span>
      </div>
      <div className="cps-compat-list">
        {compatibility.map((c) => (
          <div key={c.sourceEhr} className="cps-compat-item">
            <SourceEhrBadge ehr={c.sourceEhr} />
            <span className="cps-compat-access">{c.access}</span>
            <span className="cps-compat-status">✓ {c.status}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function SourcesStrip({ sources }: { sources: { sourceEhr: SourceEhr; details: string[] }[] }) {
  return (
    <div className="cps-sources" aria-label="Records pulled from">
      <span className="cps-sources-label">Longitudinal records pulled from</span>
      {sources.map((src) => (
        <SourceEhrBadge key={src.sourceEhr} ehr={src.sourceEhr} detail={src.details.join(", ")} />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1. Elderly Fall (Geriatrics / ED)
// ---------------------------------------------------------------------------

export function ElderlyFallSnapshotPanel({
  snapshot,
  activeId,
  onVerify,
}: {
  snapshot: ElderlyFallSnapshot;
  activeId: string | null;
  onVerify: (id: string) => void;
}) {
  const p = snapshot.patient;
  return (
    <section className="cps cps-fall" aria-labelledby="fall-heading" data-testid="elderly-fall-snapshot">
      <div className="cps-head">
        <div>
          <span className="cps-eyebrow cps-eyebrow-fall">
            Cross-EHR Instant Clinical Snapshot · Geriatrics / ED
          </span>
          <h2 id="fall-heading">Elderly Fall Instant Workup</h2>
        </div>
        <div className="cps-patient" data-testid="snapshot-patient">
          <span className="cps-patient-name">{formatDisplayName(p.name)}</span>
          <span className="cps-patient-meta">
            {p.age}
            {p.sex} · MRN {p.mrn} · {p.presentation}
          </span>
        </div>
      </div>

      <SourcesStrip sources={snapshot.sources} />

      <div className="cps-grid cps-grid-2">
        {/* 1. Active Blood Thinners + INR */}
        <article
          className="cps-tile cps-safety"
          data-testid="snapshot-tile-fall-blood-thinners"
          aria-label="Active Blood Thinners"
        >
          <header className="cps-tile-head">
            <span className="cps-tile-index">1</span>
            <h3 className="cps-tile-title">Active Blood Thinners</h3>
            <span className="cps-loinc mono">LOINC {snapshot.inrSummary.loinc}</span>
          </header>
          <div className="cps-safety-banner sev-critical" data-testid="fall-blood-thinner-warning">
            <span aria-hidden="true">⚠️</span>
            <span>{snapshot.bloodThinnerSafety.text}</span>
          </div>
          <div className="cps-inr-strip">
            <span className="cps-inr-val">{snapshot.inrSummary.value}</span>
            <span className="cps-ref">{snapshot.inrSummary.target}</span>
            <VerifyButton evidence={snapshot.inrSummary.evidence} activeId={activeId} onVerify={onVerify} />
          </div>
          <ul className="cps-bt-list">
            {snapshot.bloodThinners.map((b) => (
              <li key={b.id} className={"cps-bt class-" + b.drugClass.toLowerCase()}>
                <div className="cps-bt-main">
                  <span className="cps-bt-name">
                    {b.name} <span className="cps-bt-sig">{b.sig}</span>
                  </span>
                  <span className="cps-bt-class">{b.classLabel}</span>
                </div>
                {b.indication && (
                  <div className="cps-bt-meta">
                    {b.indication}
                    {b.lastFilledText ? ` · ${b.lastFilledText}` : ""}
                  </div>
                )}
                <TileFooter evidence={b.evidence} activeId={activeId} onVerify={onVerify} />
              </li>
            ))}
          </ul>
        </article>

        {/* 2. Medications & AGS Beers Criteria Flags */}
        <article
          className="cps-tile cps-tile-alert"
          data-testid="snapshot-tile-beers-criteria"
          aria-label="Medications & AGS Beers Criteria Flags"
        >
          <header className="cps-tile-head">
            <span className="cps-tile-index">2</span>
            <h3 className="cps-tile-title">Medications &amp; AGS Beers Criteria</h3>
            <span className="cps-when">
              {snapshot.medications.filter((m) => m.beersCriteria).length} Beers flags
            </span>
          </header>
          <ul className="cps-bt-list">
            {snapshot.medications.map((m) => (
              <li
                key={m.id}
                className={"cps-bt " + (m.beersCriteria ? "cps-beers-item" : "cps-watch-item")}
              >
                <div className="cps-bt-main">
                  <span className="cps-bt-name">{m.name}</span>
                  <span className={"cps-beers-pill " + (m.beersCriteria ? "sev-high" : "sev-watch")}>
                    {m.beersCriteria ? "⚠️ " : ""}
                    {m.flagLabel}
                  </span>
                </div>
                <div className="cps-bt-meta">{m.rationale}</div>
                <TileFooter evidence={m.evidence} activeId={activeId} onVerify={onVerify} />
              </li>
            ))}
          </ul>
        </article>

        {/* 3. PT & OT Notes */}
        <article className="cps-tile" data-testid="snapshot-tile-pt-ot" aria-label="PT & OT Notes">
          <header className="cps-tile-head">
            <span className="cps-tile-index">3</span>
            <h3 className="cps-tile-title">PT &amp; OT Mobility Notes</h3>
            <span className="cps-when">Rehab &amp; Home Health</span>
          </header>
          <div className="cps-therapy-list">
            {snapshot.therapyNotes.map((t) => (
              <div key={t.id} className="cps-therapy-card">
                <div className="cps-surg-main">
                  <span className="cps-therapy-title">
                    <span className={"cps-disc-pill disc-" + t.discipline.toLowerCase()}>
                      {t.discipline}
                    </span>
                    {t.title}
                  </span>
                  <span className="cps-surg-date">
                    {t.date} · {t.relativeText}
                  </span>
                </div>
                <ul className="cps-findings">
                  {t.highlights.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
                <TileFooter evidence={t.evidence} activeId={activeId} onVerify={onVerify} />
              </div>
            ))}
          </div>
        </article>

        {/* 4. Prior Surgeries & Joint Replacements (Explicit Laterality) */}
        <article
          className="cps-tile"
          data-testid="snapshot-tile-joint-replacements"
          aria-label="Prior Surgeries & Joint Replacements"
        >
          <header className="cps-tile-head">
            <span className="cps-tile-index">4</span>
            <h3 className="cps-tile-title">Prior Surgeries &amp; Joint Replacements</h3>
            <span className="cps-when">Laterality verified</span>
          </header>
          <div className="cps-laterality-strip" data-testid="prosthetic-laterality-pills">
            {snapshot.surgeries
              .filter((s) => s.prosthetic)
              .map((s) => (
                <span key={s.id} className="cps-joint-pill">
                  Prosthetic: <strong>{s.jointTag}</strong> ({s.date})
                </span>
              ))}
          </div>
          <ol className="cps-surg-list">
            {snapshot.surgeries.map((x) => (
              <li key={x.id} className={"cps-surg" + (x.prosthetic ? " prosthetic" : "")}>
                <div className="cps-surg-main">
                  <span className="cps-surg-name">{x.name}</span>
                  <span className={"cps-lat-badge lat-" + x.laterality.toLowerCase()}>
                    {x.jointTag} · {x.date}
                  </span>
                </div>
                {x.notes && <div className="cps-bt-meta">{x.notes}</div>}
                <TileFooter evidence={x.evidence} activeId={activeId} onVerify={onVerify} />
              </li>
            ))}
          </ol>
        </article>
      </div>

      <CompatibilityFooter compatibility={snapshot.compatibility} />
    </section>
  );
}

// ---------------------------------------------------------------------------
// 2. OB/GYN Snapshot
// ---------------------------------------------------------------------------

export function ObgynSnapshotPanel({
  snapshot,
  activeId,
  onVerify,
}: {
  snapshot: ObgynSnapshot;
  activeId: string | null;
  onVerify: (id: string) => void;
}) {
  const p = snapshot.patient;
  const h = snapshot.hemoglobin;
  return (
    <section className="cps cps-obgyn" aria-labelledby="obgyn-heading" data-testid="obgyn-snapshot">
      <div className="cps-head">
        <div>
          <span className="cps-eyebrow cps-eyebrow-obgyn">
            Cross-EHR Instant Clinical Snapshot · OB/GYN
          </span>
          <h2 id="obgyn-heading">OB/GYN Instant Snapshot</h2>
        </div>
        <div className="cps-patient" data-testid="snapshot-patient">
          <span className="cps-patient-name">{formatDisplayName(p.name)}</span>
          <span className="cps-patient-meta">
            {p.age}
            {p.sex} · MRN {p.mrn} · {p.presentation}
          </span>
        </div>
      </div>

      <SourcesStrip sources={snapshot.sources} />

      <div className="cps-grid">
        {/* 1. Blood Type & Type and Screen */}
        <article
          className="cps-tile cps-safety"
          data-testid="snapshot-tile-blood-type"
          aria-label="Blood Type & Type and Screen"
        >
          <header className="cps-tile-head">
            <span className="cps-tile-index">1</span>
            <h3 className="cps-tile-title">Blood Type &amp; Type and Screen</h3>
            <span className="cps-loinc mono">LOINC {snapshot.bloodType.loinc}</span>
          </header>
          <div className="cps-report-main">
            <span className="cps-big cps-rh-neg">{snapshot.bloodType.aboRh}</span>
            <span className="cps-sub">Antibody Screen: {snapshot.bloodType.antibodyScreen}</span>
          </div>
          <div className="cps-safety-banner sev-warning" data-testid="rhogam-warning">
            <span aria-hidden="true">⚠️</span>
            <span>{snapshot.bloodType.safetyBanner}</span>
          </div>
          <div className="cps-ref">Blood Bank date {snapshot.bloodType.date}</div>
          <TileFooter evidence={snapshot.bloodType.evidence} activeId={activeId} onVerify={onVerify} />
        </article>

        {/* 2. Last Menstrual Period (LMP) */}
        <article className="cps-tile" data-testid="snapshot-tile-lmp" aria-label="Last Menstrual Period">
          <header className="cps-tile-head">
            <span className="cps-tile-index">2</span>
            <h3 className="cps-tile-title">Last Menstrual Period (LMP)</h3>
            <span className="cps-loinc mono">LOINC {snapshot.lmp.loinc}</span>
          </header>
          <div className="cps-report-main">
            <span className="cps-big cps-ef">{snapshot.lmp.date}</span>
            <span className="cps-sub">{snapshot.lmp.relativeText}</span>
          </div>
          <ul className="cps-findings">
            <li>{snapshot.lmp.cycleNote}</li>
            <li className="hl">{snapshot.lmp.gestationalContext}</li>
          </ul>
          <TileFooter evidence={snapshot.lmp.evidence} activeId={activeId} onVerify={onVerify} />
        </article>

        {/* 3. Last Transvaginal Ultrasound (TVUS) */}
        <article
          className="cps-tile"
          data-testid="snapshot-tile-tvus"
          aria-label="Last Transvaginal Ultrasound"
        >
          <header className="cps-tile-head">
            <span className="cps-tile-index">3</span>
            <h3 className="cps-tile-title">Last Transvaginal Ultrasound</h3>
            <span className="cps-when">{snapshot.tvus.relativeText}</span>
          </header>
          <div className="cps-report-main">
            <span className="cps-big cps-cath">{snapshot.tvus.headline}</span>
            <span className="cps-sub">{snapshot.tvus.headlineSub}</span>
          </div>
          <div className="cps-ref">Study date {snapshot.tvus.date}</div>
          <ul className="cps-findings">
            {snapshot.tvus.findings.map((f) => (
              <li key={f.text} className={f.highlight ? "hl" : ""}>
                {f.text}
              </li>
            ))}
          </ul>
          <TileFooter evidence={snapshot.tvus.evidence} activeId={activeId} onVerify={onVerify} />
        </article>

        {/* 4. Pap Smears */}
        <article className="cps-tile" data-testid="snapshot-tile-pap" aria-label="Pap Smears">
          <header className="cps-tile-head">
            <span className="cps-tile-index">4</span>
            <h3 className="cps-tile-title">Pap Smears</h3>
            <span className="cps-when">{snapshot.papSmear.date}</span>
          </header>
          <div className="cps-report-main">
            <span className="cps-big cps-ok-val">{snapshot.papSmear.cytology}</span>
            <span className="cps-pill-ok">✓ {snapshot.papSmear.hpvCoTest}</span>
          </div>
          <ul className="cps-findings">
            <li>{snapshot.papSmear.cytologyDetail}</li>
            <li>{snapshot.papSmear.nextDue}</li>
          </ul>
          <TileFooter evidence={snapshot.papSmear.evidence} activeId={activeId} onVerify={onVerify} />
        </article>

        {/* 5. STI Panel / Screening History */}
        <article className="cps-tile" data-testid="snapshot-tile-sti" aria-label="STI Panel">
          <header className="cps-tile-head">
            <span className="cps-tile-index">5</span>
            <h3 className="cps-tile-title">STI Panel / Screening</h3>
            <span className="cps-when">{snapshot.stiPanel.date}</span>
          </header>
          <div className="cps-pill-grid">
            {snapshot.stiPanel.results.map((r) => (
              <span key={r.name} className="cps-sti-pill">
                <strong>{r.name}:</strong> {r.result}
              </span>
            ))}
          </div>
          <div className="cps-ref">All 5 screening assays negative / non-reactive ({snapshot.stiPanel.relativeText})</div>
          <TileFooter evidence={snapshot.stiPanel.evidence} activeId={activeId} onVerify={onVerify} />
        </article>

        {/* 6. Last Hemoglobin */}
        <article
          className="cps-tile cps-tile-alert"
          data-testid="snapshot-tile-hemoglobin"
          aria-label="Last Hemoglobin"
        >
          <header className="cps-tile-head">
            <span className="cps-tile-index">6</span>
            <h3 className="cps-tile-title">{h.title}</h3>
            <span className="cps-loinc mono">LOINC {h.loinc}</span>
          </header>
          <div className="cps-lab-main">
            <span className="cps-assay">
              {h.hctDisplay} · {h.mcvDisplay}
            </span>
            <span className="cps-big flag-low">{h.valueDisplay}</span>
            <span className="cps-flag flag-low">↓ LOW</span>
          </div>
          <div className="cps-ref">Reference {h.referenceText}</div>
          <div className="cps-trend-row">
            <span className="cps-trend trend-falling">Falling</span>
            <span className="cps-prev">
              prev <strong>{h.previousDisplay}</strong> {h.intervalText}
            </span>
            <span className="cps-delta">{h.deltaText}</span>
          </div>
          <button
            type="button"
            className={"cps-prev-link" + (activeId === h.previousEvidence.id ? " active" : "")}
            onClick={() => onVerify(h.previousEvidence.id)}
          >
            Verify previous result
          </button>
          <TileFooter evidence={h.evidence} activeId={activeId} onVerify={onVerify} />
        </article>
      </div>

      <CompatibilityFooter compatibility={snapshot.compatibility} />
    </section>
  );
}

// ---------------------------------------------------------------------------
// 3. Pediatrics Snapshot
// ---------------------------------------------------------------------------

export function PediatricsSnapshotPanel({
  snapshot,
  activeId,
  onVerify,
}: {
  snapshot: PediatricsSnapshot;
  activeId: string | null;
  onVerify: (id: string) => void;
}) {
  const p = snapshot.patient;
  const w = snapshot.weightAllergiesMeds;
  return (
    <section
      className="cps cps-peds"
      aria-labelledby="peds-heading"
      data-testid="pediatrics-snapshot"
    >
      <div className="cps-head">
        <div>
          <span className="cps-eyebrow cps-eyebrow-peds">
            Cross-EHR Instant Clinical Snapshot · Pediatrics
          </span>
          <h2 id="peds-heading">Pediatrics Instant Snapshot</h2>
        </div>
        <div className="cps-patient" data-testid="snapshot-patient">
          <span className="cps-patient-name">{formatDisplayName(p.name)}</span>
          <span className="cps-patient-meta">
            {p.age}
            {p.sex} · MRN {p.mrn} · {p.presentation}
          </span>
        </div>
      </div>

      <SourcesStrip sources={snapshot.sources} />

      <div className="cps-grid">
        {/* 1. Vaccinations / Immunization Registry */}
        <article
          className="cps-tile"
          data-testid="snapshot-tile-vaccinations"
          aria-label="Vaccinations / Immunization Registry"
        >
          <header className="cps-tile-head">
            <span className="cps-tile-index">1</span>
            <h3 className="cps-tile-title">Vaccinations &amp; Registry</h3>
            <span className="cps-when">State IIS</span>
          </header>
          <div className="cps-ref">{snapshot.vaccinations.summary}</div>
          <div className="cps-pill-grid">
            {snapshot.vaccinations.pills.map((v) => (
              <span
                key={v.vaccine}
                className={v.status === "due" ? "cps-vax-pill due" : "cps-vax-pill ok"}
              >
                {v.vaccine} {v.series} {v.status === "up-to-date" ? "✓" : "⚠️"}
              </span>
            ))}
          </div>
          <TileFooter evidence={snapshot.vaccinations.evidence} activeId={activeId} onVerify={onVerify} />
        </article>

        {/* 2. Prior X-Rays & Imaging */}
        <article
          className="cps-tile"
          data-testid="snapshot-tile-xrays"
          aria-label="Prior X-Rays & Imaging"
        >
          <header className="cps-tile-head">
            <span className="cps-tile-index">2</span>
            <h3 className="cps-tile-title">Prior X-Rays &amp; Imaging</h3>
            <span className="cps-when">{snapshot.xrays.length} studies</span>
          </header>
          <div className="cps-therapy-list">
            {snapshot.xrays.map((xr) => (
              <div key={xr.id} className="cps-therapy-card">
                <div className="cps-surg-main">
                  <span className="cps-surg-name">{xr.title}</span>
                  <span className="cps-surg-date">{xr.relativeText}</span>
                </div>
                <div className="cps-bt-meta">{xr.impression}</div>
                <TileFooter evidence={xr.evidence} activeId={activeId} onVerify={onVerify} />
              </div>
            ))}
          </div>
        </article>

        {/* 3. Weight, Allergies & Pediatric Meds */}
        <article
          className="cps-tile cps-safety"
          data-testid="snapshot-tile-peds-weight-meds"
          aria-label="Weight, Allergies & Pediatric Meds"
        >
          <header className="cps-tile-head">
            <span className="cps-tile-index">3</span>
            <h3 className="cps-tile-title">Weight, Allergies &amp; Meds</h3>
            <span className="cps-when">Dosing ready</span>
          </header>

          <div className="cps-weight-box">
            <div className="cps-report-main">
              <span className="cps-big cps-ef">{w.weightKg} kg</span>
              <span className="cps-sub">({w.weightLb} lb · {w.weightDate})</span>
            </div>
            <div className="cps-bt-meta">{w.dosingHint}</div>
            <TileFooter evidence={w.weightEvidence} activeId={activeId} onVerify={onVerify} />
          </div>

          <div className="cps-safety-banner sev-critical" data-testid="peds-allergy-warning">
            <span aria-hidden="true">⚠️</span>
            <span>
              <strong>Allergy: {w.allergy.substance}</strong> ({w.allergy.reaction}) — avoid beta-lactams
            </span>
          </div>
          <TileFooter evidence={w.allergy.evidence} activeId={activeId} onVerify={onVerify} />

          <div className="cps-bt">
            <div className="cps-bt-main">
              <span className="cps-bt-name">{w.activeMed.name}</span>
              <span className="cps-bt-class">Active PRN</span>
            </div>
            <div className="cps-bt-meta">
              {w.activeMed.sig} · {w.activeMed.indication}
            </div>
            <TileFooter evidence={w.activeMed.evidence} activeId={activeId} onVerify={onVerify} />
          </div>
        </article>
      </div>

      <CompatibilityFooter compatibility={snapshot.compatibility} />
    </section>
  );
}
