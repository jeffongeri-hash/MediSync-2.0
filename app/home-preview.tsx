"use client";

import { useState } from "react";
import { RollingCounter, SlidingPillTrack } from "./motion-primitives";
import { ShieldDuotoneIcon, SidebarDuotoneIcon } from "./site-icons";

type QueryItem = {
  id: string;
  chip: string;
  question: string;
  routeLabel: string;
  routeTone: "verified" | "indexed" | "abstained";
  latency: string;
  summary: string;
  detail: string;
  bullets?: { text: string; source: string }[];
  citations: { label: string; meta: string }[];
};

const QUERIES: [QueryItem, ...QueryItem[]] = [
  {
    id: "brief",
    chip: "30-sec chart brief",
    question: "Synthesize outside Epic and Cerner records before I walk in.",
    routeLabel: "Longitudinal FHIR R4 + Fax",
    routeTone: "indexed",
    latency: "2.7 ms",
    summary:
      "72yo female · Chest Pain. Elevated outside NT-proBNP (1,646.7 pg/mL), active Apixaban 5 mg BID, Full Code, severe Penicillin anaphylaxis.",
    detail:
      "Synthesized from Epic Hyperspace, Oracle Health (Cerner), and 5 identity-verified referral pages. 1 wrong-patient fax page (MRN 849298) quarantined.",
    bullets: [
      {
        text: "NT-proBNP 1,646.7 pg/mL (LOINC 33762-6) — elevated above age-adjusted cutoff",
        source: "Epic · Fax p. 2",
      },
      {
        text: "Apixaban 5 mg PO BID reconciled across outside fill and inpatient MAR",
        source: "Oracle Health",
      },
      {
        text: "Full Code confirmed · Severe Penicillin allergy (anaphylaxis) pinned",
        source: "FHIR Hard-route",
      },
    ],
    citations: [
      { label: "Epic + Cerner FHIR R4", meta: "1,092 resources · Reconciled" },
      { label: "Cardiology Referral Fax", meta: "5 cleared · 1 blocked" },
    ],
  },
  {
    id: "ntprobnp",
    chip: "NT-proBNP & cardiac workup",
    question: "What is the most recent NT-proBNP and cardiac context?",
    routeLabel: "Pre-indexed FHIR R4",
    routeTone: "indexed",
    latency: "2.4 ms",
    summary: "NT-proBNP is 1,646.7 pg/mL (LOINC 33762-6), elevated above age-adjusted threshold.",
    detail:
      "Mapped explicitly to NT-proBNP (33762-6), never conflated with a basic metabolic panel. Pulled from outside cardiology referral page 2 and cross-checked against active Chest Pain chief complaint.",
    citations: [
      { label: "LOINC 33762-6 · Observation", meta: "1,646.7 pg/mL · Outside Epic" },
      { label: "Cardiology Referral PDF", meta: "Page 2 · Identity verified" },
    ],
  },
  {
    id: "conflicts",
    chip: "Med & allergy conflicts",
    question: "Check severe drug allergies and cross-EHR anticoagulation conflicts.",
    routeLabel: "Deterministic hard-route · 0 AI",
    routeTone: "verified",
    latency: "1.4 ms",
    summary:
      "Severe Penicillin anaphylaxis pinned; Apixaban 5 mg BID active in Oracle Health with no duplicate oral anticoagulant.",
    detail:
      "Safety-critical allergy and anticoagulation checks bypass the language model entirely and reconcile directly from normalized FHIR R4 AllergyIntolerance and MedicationRequest resources.",
    citations: [
      { label: "FHIR AllergyIntolerance", meta: "Penicillin · Anaphylaxis" },
      { label: "MedicationRequest · Cerner", meta: "Apixaban 5 mg PO BID · Active" },
    ],
  },
  {
    id: "abstention",
    chip: "Prior echo report?",
    question: "What was the ejection fraction on her 2026 transthoracic echocardiogram?",
    routeLabel: "Abstained · Not in chart",
    routeTone: "abstained",
    latency: "2.1 ms",
    summary: "Not documented in the verified chart. MediSync abstains instead of hallucinating.",
    detail:
      "No 2026 echocardiogram report exists across the 1,092 indexed resources. Page 4 of the incoming fax referenced an echo for MRN 849298 and was quarantined at the identity gate.",
    citations: [
      { label: "Deterministic Abstention", meta: "100% on missing-data traps" },
      { label: "Identity Gate Log", meta: "Page 4 · MRN mismatch blocked" },
    ],
  },
];

export function HomePreview() {
  const [activeId, setActiveId] = useState<string>(QUERIES[0].id);
  const active = QUERIES.find((q) => q.id === activeId) ?? QUERIES[0];

  return (
    <div className="hp-shell" role="region" aria-label="Interactive MediSync clinical workspace preview">
      <div className="hp-context-bar">
        <div className="hp-clinician">
          {/* eslint-disable-next-line @next/next/no-img-element -- static local avatar avoids Next image inline styles under strict CSP */}
          <img
            src="/images/clinician-avatar.png"
            alt="Dr. Elena Ramirez, Attending Physician"
            width={40}
            height={40}
            className="hp-avatar"
          />
          <div className="hp-clinician-meta">
            <span className="hp-clinician-name">Dr. Elena Ramirez</span>
            <span className="hp-clinician-role">Attending · Emergency Medicine</span>
          </div>
        </div>

        <div className="hp-patient-group">
          <div className="hp-patient-pill">
            <span className="hp-patient-name">Edythe Kassulke</span>
            <span className="hp-patient-sep" aria-hidden="true">
              ·
            </span>
            <span className="hp-patient-tag">Chest Pain</span>
            <span className="hp-patient-sep" aria-hidden="true">
              ·
            </span>
            <span className="hp-patient-mono">FHIR R4</span>
          </div>
          <span className="hp-status-pill hp-status-verified">
            <span className="hp-dot hp-dot-green" aria-hidden="true" />
            Identity verified
          </span>
        </div>
      </div>

      <div className="hp-grid">
        <section className="hp-card" aria-labelledby="hp-safety-title">
          <div className="hp-card-head">
            <div className="hp-card-title-row">
              <ShieldDuotoneIcon />
              <h2 id="hp-safety-title" className="hp-card-title">
                Pinned Safety Panel
              </h2>
            </div>
            <span className="hp-status-pill hp-status-neutral">
              <span className="hp-dot hp-dot-blue" aria-hidden="true" />
              Hard-routed
            </span>
          </div>

          <div className="hp-safety-stack">
            <div className="hp-tile-pair">
              <div className="hp-tile">
                <span className="hp-tile-label">Code Status</span>
                <span className="hp-tile-value">Full Code</span>
                <span className="hp-tile-sub">FHIR Goal · Confirmed</span>
              </div>
              <div className="hp-tile">
                <span className="hp-tile-label">Severe Allergy</span>
                <span className="hp-tile-value">Penicillin</span>
                <span className="hp-tile-sub">Anaphylaxis · High risk</span>
              </div>
            </div>

            <div className="hp-tile">
              <div className="hp-tile-top">
                <span className="hp-tile-label">Key Biomarker · Chest Pain</span>
                <span className="hp-mono-chip">LOINC 33762-6</span>
              </div>
              <div className="hp-lab-row">
                <span className="hp-lab-number"><RollingCounter value="1,646.7" ariaLabel="1,646.7" /></span>
                <span className="hp-lab-unit">pg/mL · NT-proBNP</span>
              </div>
              <span className="hp-tile-sub">Outside Epic transfer · Referral page 2</span>
            </div>

            <div className="hp-tile">
              <div className="hp-tile-top">
                <span className="hp-tile-label">Identity Gate</span>
                <span className="hp-status-pill hp-status-blocked">
                  <span className="hp-dot hp-dot-red" aria-hidden="true" />1 page blocked
                </span>
              </div>
              <span className="hp-tile-value">5 of 6 referral pages verified</span>
              <span className="hp-tile-sub">Page 4 mismatched DOB / MRN — quarantined before AI</span>
            </div>
          </div>
        </section>

        <section className="hp-card" aria-labelledby="hp-sidebar-title">
          <div className="hp-card-head">
            <div className="hp-card-title-row">
              <SidebarDuotoneIcon />
              <h2 id="hp-sidebar-title" className="hp-card-title">
                Cited Clinical Sidebar
              </h2>
            </div>
            <span className="hp-mono-chip"><RollingCounter value={active.latency} /></span>
          </div>

          <SlidingPillTrack
            activeKey={active.id}
            className="hp-chips"
            ariaLabel="Example clinical sidebar prompts"
          >
            {QUERIES.map((item) => {
              const selected = item.id === active.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={selected ? "hp-chip hp-chip-active" : "hp-chip"}
                  onClick={() => setActiveId(item.id)}
                >
                  {item.chip}
                </button>
              );
            })}
          </SlidingPillTrack>

          <div className="hp-answer-surface" role="tabpanel" aria-live="polite">
            <div className="hp-answer-top">
              <span
                className={
                  active.routeTone === "verified"
                    ? "hp-status-pill hp-status-verified"
                    : active.routeTone === "abstained"
                      ? "hp-status-pill hp-status-caution"
                      : "hp-status-pill hp-status-neutral"
                }
              >
                <span
                  className={
                    active.routeTone === "verified"
                      ? "hp-dot hp-dot-green"
                      : active.routeTone === "abstained"
                        ? "hp-dot hp-dot-amber"
                        : "hp-dot hp-dot-blue"
                  }
                  aria-hidden="true"
                />
                {active.routeLabel}
              </span>
              <span className="hp-answer-chart">1,092 resources indexed</span>
            </div>

            <p className="hp-question-line">{active.question}</p>
            <p className="hp-answer-summary">{active.summary}</p>

            {active.bullets ? (
              <ul className="hp-brief-list" aria-label="Synthesized chart highlights">
                {active.bullets.map((b) => (
                  <li key={b.text} className="hp-brief-item">
                    <span className="hp-brief-text">{b.text}</span>
                    <span className="hp-brief-source">{b.source}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hp-answer-detail">{active.detail}</p>
            )}

            <div className="hp-citations" aria-label="Source citations">
              {active.citations.map((cite) => (
                <div key={cite.label} className="hp-citation-pill">
                  <span className="hp-citation-label">{cite.label}</span>
                  <span className="hp-citation-meta">{cite.meta}</span>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
