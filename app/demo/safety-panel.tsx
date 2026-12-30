"use client";

// Deterministic safety panel shown above the sidebar chat: code status, allergies, medication
// conflicts and complaint-triggered facts, with no AI. Synthetic data only.
import React, { useState } from "react";
import type { PanelFact, SafetyPanelView } from "@/lib/safety-panel/fhir-adapter";
import { ShieldDuotoneIcon, StatusPill } from "../site-icons";
import { EmptyState, RollingCounter } from "../motion-primitives";
import { formatDisplayNamesInText } from "@/lib/display-name";
import "./safety-panel.css";

const MAX_ROWS = 3;

function FactList({ facts, empty }: { facts: PanelFact[]; empty: string }) {
  const [open, setOpen] = useState(false);
  if (facts.length === 0) return <span className="hp-tile-value sp-empty">{empty}</span>;
  const shown = open ? facts : facts.slice(0, MAX_ROWS);
  return (
    <>
      <ul className="sp-facts">
        {shown.map((f, i) => (
          <li key={f.source + i} title={formatDisplayNamesInText(f.source)}>
            <span className="hp-tile-value sp-fact-text">{formatDisplayNamesInText(f.text)}</span>
            {f.date && <span className="hp-tile-sub sp-fact-date">{f.date}</span>}
          </li>
        ))}
      </ul>
      {facts.length > MAX_ROWS && (
        <button type="button" className="sp-more" onClick={() => setOpen((v) => !v)}>
          {open ? "Show less" : "+" + (facts.length - MAX_ROWS) + " more"}
        </button>
      )}
    </>
  );
}

export function SafetyPanelStrip({ panel, compact = false }: { panel: SafetyPanelView | null; compact?: boolean }) {
  const [collapsed, setCollapsed] = useState(compact);
  if (!panel) return null;
  const conflicts = panel.medications.conflicts;
  return (
    <div className={compact ? "sp-panel sp-compact" : "sp-panel"} role="region" aria-label="Safety panel" data-testid="safety-panel">
      {panel.identityWarning !== null && (
        <div className="hp-tile sp-identity" role="alert" data-testid="identity-warning">
          <strong>Identity warning — mismatched pages hidden from the model.</strong>
          <span>{formatDisplayNamesInText(panel.identityWarning)}</span>
        </div>
      )}
      <div className="sp-head">
        <span className="hp-card-title-row">
          <ShieldDuotoneIcon />
          <span className="sp-title">Safety panel</span>
        </span>
        <span className="sp-noai"><span className="hp-dot hp-dot-green" aria-hidden="true" />No AI · from records</span>
        <button
          type="button"
          className="sp-toggle"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((v) => !v)}
        >
          {collapsed ? "Show" : "Hide"}
        </button>
      </div>
      {compact && collapsed && (
        <dl className="sp-summary" data-testid="sp-summary">
          <div>
            <dt>Code status</dt>
            <dd>{panel.codeStatus.facts[0] ? formatDisplayNamesInText(panel.codeStatus.facts[0].text) : "Not documented"}</dd>
          </div>
          <div>
            <dt>Allergies</dt>
            <dd>
              {panel.allergies.facts[0] ? formatDisplayNamesInText(panel.allergies.facts[0].text) : "None documented"}
              {panel.allergies.facts.length > 1 ? " +" + (panel.allergies.facts.length - 1) : ""}
            </dd>
          </div>
          <div>
            <dt>Med conflicts</dt>
            <dd>
              {conflicts.length > 0 ? (
                <StatusPill tone="blocked"><RollingCounter value={String(conflicts.length)} /> Conflict</StatusPill>
              ) : (
                <StatusPill tone="verified">None</StatusPill>
              )}
            </dd>
          </div>
        </dl>
      )}
      {panel.chiefComplaint && !(compact && collapsed) && (
        <div className="hp-tile sp-cc" data-testid="chief-complaint" title={panel.chiefComplaintSource ?? undefined}>
          <span className="hp-tile-label">Chief complaint · Encounter.reasonCode</span>
          <span className="hp-tile-value">CC: {panel.chiefComplaint}</span>
        </div>
      )}
      {!collapsed && (
        <div className="sp-grid">
          <div className="hp-tile sp-row" data-testid="sp-code-status">
            <span className="hp-tile-label sp-label">Code status</span>
            <div className="sp-value">
              <FactList facts={panel.codeStatus.facts} empty="Not documented" />
              {panel.codeStatus.conflict && <div className="sp-conflict">{panel.codeStatus.conflict}</div>}
            </div>
            <span className="hp-tile-sub">FHIR Goal · {panel.codeStatus.facts.length ? "From records" : "No order on file"}</span>
          </div>
          <div className="hp-tile sp-row" data-testid="sp-allergies">
            <span className="hp-tile-label sp-label">Allergies</span>
            <div className="sp-value">
              <FactList facts={panel.allergies.facts} empty="None documented" />
              {panel.allergies.conflict && <div className="sp-conflict">{panel.allergies.conflict}</div>}
            </div>
            <span className="hp-tile-sub">FHIR AllergyIntolerance</span>
          </div>
          <div className={conflicts.length ? "hp-tile sp-row sp-wide sp-alert" : "hp-tile sp-row sp-wide"} data-testid="sp-med-conflicts">
            <div className="hp-tile-top">
              <span className="hp-tile-label sp-label">Med conflicts</span>
              {conflicts.length > 0 && (
                <StatusPill tone="blocked"><RollingCounter value={String(conflicts.length)} /> Conflict</StatusPill>
              )}
            </div>
            <div className="sp-value">
              {conflicts.length === 0 ? (
                <EmptyState
                  testId="no-conflicts"
                  title="No conflicts found"
                  detail={`Checked ${panel.medications.list.length} listed medications against the safety rules.`}
                />
              ) : (
                <ul className="sp-facts">
                  {conflicts.map((c, i) => (
                    <li key={c.drug + i}>
                      <span className="hp-tile-value sp-fact-text">{c.drug}</span>
                      <span className="sp-detail">
                        {c.current ? formatDisplayNamesInText(c.current.text) : "not on newest list"}
                        {c.others.length > 0 && " ↔ " + c.others.map((o) => formatDisplayNamesInText(o.text)).join(" ↔ ")}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <span className="hp-tile-sub">FHIR MedicationRequest · RxNorm</span>
          </div>
          {panel.complaint && (
            <div className="hp-tile sp-row sp-wide sp-complaint" data-testid="sp-complaint-items">
              <div className="hp-tile-top">
                <span className="hp-tile-label sp-label">For this CC</span>
                <span className="hp-tile-sub sp-groups">{panel.complaint.groups.join(" · ")}</span>
              </div>
              <div className="sp-topics">
                {panel.complaint.topics.map((t) => (
                  <div key={t.topic} className="sp-topic">
                    <span className="sp-topic-label">{t.label}</span>
                    {t.facts.length === 0 ? (
                      <span className="sp-detail">not found in chart</span>
                    ) : (
                      t.facts.map((f, i) => (
                        <span key={f.source + i} className="sp-detail sp-topic-fact" title={formatDisplayNamesInText(f.source)}>
                          {formatDisplayNamesInText(f.text)}
                          {f.date ? " (" + f.date + ")" : ""}
                        </span>
                      ))
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
