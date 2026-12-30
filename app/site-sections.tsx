import { RollingCounter } from "./motion-primitives";

function SafetyLockIcon() {
  return (
    <svg className="home-duotone-icon" viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="8" fill="#E8F0FE" />
      <path
        d="M14 6.5 8 9v4.5c0 3.9 2.55 7.45 6 8.65 3.45-1.2 6-4.75 6-8.65V9l-6-2.5Z"
        fill="#1D4ED8"
      />
      <path
        d="m11.6 14 1.65 1.65 3.25-3.25"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IdentityGateIcon() {
  return (
    <svg className="home-duotone-icon" viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="8" fill="#FEF2F2" />
      <rect x="7" y="7.5" width="14" height="13" rx="3" fill="#FCA5A5" />
      <circle cx="14" cy="12.5" r="2.2" fill="#B91C1C" />
      <path d="M10.5 18c.7-1.6 2-2.4 3.5-2.4s2.8.8 3.5 2.4" fill="#B91C1C" />
    </svg>
  );
}

function AbstentionIcon() {
  return (
    <svg className="home-duotone-icon" viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="8" fill="#ECFDF5" />
      <circle cx="14" cy="14" r="7" fill="#10B981" />
      <path
        d="m11.2 14.1 1.9 1.9 3.7-3.8"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FhirCoreIcon() {
  return (
    <svg className="home-stage-icon" viewBox="0 0 36 36" aria-hidden="true">
      <rect width="36" height="36" rx="12" fill="#E8F0FE" />
      <rect x="8" y="10" width="12" height="16" rx="3" fill="#93C5FD" />
      <rect x="16" y="10" width="12" height="16" rx="3" fill="#1D4ED8" />
      <rect x="19" y="15" width="6" height="2" rx="1" fill="#FFFFFF" />
      <rect x="19" y="19" width="4.5" height="2" rx="1" fill="#BFDBFE" />
    </svg>
  );
}

function ModelTuneIcon() {
  return (
    <svg className="home-stage-icon" viewBox="0 0 36 36" aria-hidden="true">
      <rect width="36" height="36" rx="12" fill="#ECFDF5" />
      <rect x="8" y="20" width="4.5" height="7" rx="2" fill="#6EE7B7" />
      <rect x="15.5" y="15" width="4.5" height="12" rx="2" fill="#10B981" />
      <rect x="23" y="9" width="5" height="18" rx="2" fill="#047857" />
    </svg>
  );
}

const SANDBOXES = [
  "Epic Sandbox",
  "Oracle Health (Cerner)",
  "Meditech",
  "athenahealth",
  "SMART on FHIR R4",
];

const FHIR_RULES = [
  {
    domain: "Code Status & Goals",
    resource: "FHIR Goal · Order",
    guarantee: "Read directly from source orders — zero LLM generation.",
  },
  {
    domain: "Severe Allergies",
    resource: "FHIR AllergyIntolerance",
    guarantee: "Anaphylaxis and high-severity reactions pinned above the sidebar.",
  },
  {
    domain: "Medication Conflicts",
    resource: "FHIR MedicationRequest",
    guarantee: "RxNorm reconciliation across outside fills and inpatient MAR.",
  },
  {
    domain: "Identity Verification",
    resource: "MRN + DOB Page Gate",
    guarantee: "Wrong-patient referral pages quarantined before any model runs.",
  },
];

const MODEL_BENCHMARKS = [
  {
    name: "MedGemma 4B · Base",
    score: "101 / 154",
    pct: "65.6%",
    fillClass: "home-bar-fill-66",
    note: "Baseline on 154 stress-chart clinical questions",
    highlight: false,
  },
  {
    name: "MedGemma 4B · Fine-tuned",
    score: "113 / 154",
    pct: "73.4%",
    fillClass: "home-bar-fill-73",
    note: "+12 questions after first synthetic fine-tuning pass",
    highlight: false,
  },
  {
    name: "MedGemma 27B · Model-alone",
    score: "138 / 154",
    pct: "89.6%",
    fillClass: "home-bar-fill-90",
    note: "Scaling clinical synthesis on synthetic longitudinal charts",
    highlight: false,
  },
  {
    name: "MedGemma 27B + Safety Layer & Final Check",
    score: "148 / 154",
    pct: "96.1%",
    fillClass: "home-bar-fill-96",
    note: "Deterministic FHIR hard-routing + citation verification",
    highlight: true,
  },
];

const METRICS = [
  {
    value: "100%",
    label: "Missing-data abstention",
    detail: "3 of 3 missing-data traps abstained with zero fabricated clinical claims.",
  },
  {
    value: "2.7 ms",
    label: "Warm query latency",
    detail: "Pre-indexed p50 answer retrieval across a 1,092-resource stress chart.",
  },
  {
    value: "0",
    label: "Mismatched pages sent to AI",
    detail:
      "Wrong-patient referral pages are isolated at the identity gate with an explicit warning.",
  },
];

export function SafetySection() {
  return (
    <section id="safety" className="home-section" aria-labelledby="safety-h">
      <div className="home-safety-grid">
        <div className="home-safety-copy">
          <h2 id="safety-h" className="home-h2">
            Safety never waits on a language model.
          </h2>
          <p className="home-section-lede">
            Code status, severe allergies, active medication conflicts, and wrong-patient fax pages
            are resolved deterministically from source records before any model runs.
          </p>

          <ul className="home-feature-list">
            <li className="home-feature-item">
              <SafetyLockIcon />
              <div>
                <h3 className="home-feature-title">Hard-routed clinical safety</h3>
                <p className="home-feature-text">
                  Code status, allergies, and anticoagulation conflicts read straight from FHIR R4
                  source resources with zero LLM generation.
                </p>
              </div>
            </li>
            <li className="home-feature-item">
              <IdentityGateIcon />
              <div>
                <h3 className="home-feature-title">Page-level identity quarantine</h3>
                <p className="home-feature-text">
                  Every scanned page is checked against the active patient&apos;s MRN and DOB.
                  Mismatched pages stay hidden with an explicit clinician warning.
                </p>
              </div>
            </li>
            <li className="home-feature-item">
              <AbstentionIcon />
              <div>
                <h3 className="home-feature-title">Deterministic abstention</h3>
                <p className="home-feature-text">
                  When a lab or imaging report is absent from the verified chart, MediSync says so
                  immediately instead of filling in plausible text.
                </p>
              </div>
            </li>
          </ul>
        </div>

        <div className="home-safety-visual" aria-label="Intercepted mismatched page example">
          <div className="home-visual-head">
            <div>
              <p className="home-visual-title">Identity Gate Interception</p>
              <p className="home-visual-sub">Outside Cardiology Fax · 6 pages scanned</p>
            </div>
            <span className="hp-status-pill hp-status-blocked">
              <span className="hp-dot hp-dot-red" aria-hidden="true" />
              Conflict blocked
            </span>
          </div>

          <div className="home-intercept-box">
            <div className="home-intercept-row">
              <span className="home-intercept-k">Active Chart</span>
              <span className="home-intercept-v">
                Edythe Kassulke · DOB 1954-08-14 · MRN 849201
              </span>
            </div>
            <div className="home-intercept-row home-intercept-mismatch">
              <span className="home-intercept-k">Intercepted Page 4</span>
              <span className="home-intercept-v">DOB 1961-03-22 · MRN 849298 · Quarantined</span>
            </div>
          </div>

          <div className="home-trail-box">
            <div className="home-trail-head">
              <span className="home-trail-title">Verified Citation Trail</span>
              <span className="hp-status-pill hp-status-verified">
                <span className="hp-dot hp-dot-green" aria-hidden="true" />5 pages cleared
              </span>
            </div>
            <ul className="home-trail-list">
              <li className="home-trail-item">
                <span className="home-trail-doc">Pages 1–2 · Cardiac Biomarkers</span>
                <span className="home-trail-code">NT-proBNP 33762-6 · 1,646.7 pg/mL</span>
              </li>
              <li className="home-trail-item">
                <span className="home-trail-doc">Page 3 · Medication List</span>
                <span className="home-trail-code">Apixaban 5 mg BID · Reconciled</span>
              </li>
              <li className="home-trail-item">
                <span className="home-trail-doc">Pages 5–6 · Allergy &amp; Code Sheet</span>
                <span className="home-trail-code">Penicillin · Full Code · Pinned</span>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

export function ArchitectureSection() {
  return (
    <section id="architecture" className="home-section" aria-labelledby="arch-h">
      <div className="home-section-head">
        <h2 id="arch-h" className="home-h2">
          FHIR R4 determinism paired with fine-tuned clinical models.
        </h2>
        <p className="home-section-lede">
          SMART on FHIR R4 rules own safety-critical facts, while custom fine-tuned MedGemma sidebar
          models synthesize longitudinal records strictly on synthetic data — zero real PHI.
        </p>
      </div>

      <div className="home-arch-grid">
        <article className="home-arch-card">
          <div className="home-arch-head">
            <FhirCoreIcon />
            <span className="hp-status-pill hp-status-neutral">
              <span className="hp-dot hp-dot-blue" aria-hidden="true" />
              SMART on FHIR R4
            </span>
          </div>
          <h3 className="home-arch-title">Deterministic FHIR R4 Hard-Routing</h3>
          <p className="home-arch-text">
            Safety-critical clinical facts never pass through probabilistic generation. Every lab,
            allergy, and medication normalizes to LOINC and RxNorm before the sidebar renders.
          </p>

          <ul className="home-arch-rules">
            {FHIR_RULES.map((rule) => (
              <li key={rule.domain} className="home-arch-rule">
                <div className="home-arch-rule-top">
                  <span className="home-arch-rule-name">{rule.domain}</span>
                  <span className="hp-mono-chip">{rule.resource}</span>
                </div>
                <p className="home-arch-rule-desc">{rule.guarantee}</p>
              </li>
            ))}
          </ul>
        </article>

        <article className="home-arch-card">
          <div className="home-arch-head">
            <ModelTuneIcon />
            <span className="hp-status-pill hp-status-verified">
              <span className="hp-dot hp-dot-green" aria-hidden="true" />
              Synthetic-only training
            </span>
          </div>
          <h3 className="home-arch-title">Fine-Tuned Clinical Sidebar LLMs</h3>
          <p className="home-arch-text">
            We fine-tune domain-specific MedGemma models for longitudinal chart briefs and cited
            answers on our 3,247-example synthetic corpus across 929 Synthea patients — zero real
            PHI.
          </p>

          <ul
            className="home-bench-list"
            aria-label="Clinical LLM stress-chart benchmark progression"
          >
            {MODEL_BENCHMARKS.map((row) => (
              <li
                key={row.name}
                className={
                  row.highlight ? "home-bench-item home-bench-item-lead" : "home-bench-item"
                }
              >
                <div className="home-bench-top">
                  <span className="home-bench-name">{row.name}</span>
                  <span className="home-bench-score">
                    {row.highlight ? <RollingCounter value={row.score} /> : row.score}{" "}
                    <span className="home-bench-pct">({row.pct})</span>
                  </span>
                </div>
                <div className="home-bench-track" aria-hidden="true">
                  <div
                    className={
                      row.highlight
                        ? `home-bench-fill home-bench-fill-lead ${row.fillClass}`
                        : `home-bench-fill ${row.fillClass}`
                    }
                  />
                </div>
                <p className="home-bench-note">{row.note}</p>
              </li>
            ))}
          </ul>

          <div className="home-corpus-strip">
            <div className="home-corpus-stat">
              <span className="home-corpus-num">
                <RollingCounter value="3,247" />
              </span>
              <span className="home-corpus-lbl">Synthetic examples</span>
            </div>
            <div className="home-corpus-stat">
              <span className="home-corpus-num">
                <RollingCounter value="929" />
              </span>
              <span className="home-corpus-lbl">Synthea patients</span>
            </div>
            <div className="home-corpus-stat">
              <span className="home-corpus-num">0</span>
              <span className="home-corpus-lbl">Real PHI used</span>
            </div>
          </div>
        </article>
      </div>

      <ul className="home-sandbox-strip" aria-label="Supported synthetic EHR sandboxes">
        {SANDBOXES.map((name) => (
          <li key={name} className="home-sandbox-pill">
            <span className="hp-dot hp-dot-blue" aria-hidden="true" />
            {name}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function MetricsSection() {
  return (
    <section className="home-metrics-section" aria-labelledby="metrics-h">
      <h2 id="metrics-h" className="sr-only">
        Measured reliability benchmarks
      </h2>
      <ul className="home-metrics-strip">
        {METRICS.map((m) => (
          <li key={m.label} className="home-metric-item">
            <p className="home-metric-value">
              <RollingCounter value={m.value} />
            </p>
            <p className="home-metric-label">{m.label}</p>
            <p className="home-metric-detail">{m.detail}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
