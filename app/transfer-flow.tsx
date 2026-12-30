"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CheckGlyph, prefersReducedMotion, RollingCounter } from "./motion-primitives";
import { ChartDuotoneIcon, ShieldDuotoneIcon, SidebarDuotoneIcon, TransferDuotoneIcon } from "./site-icons";
import "./transfer-flow.css";

export type FlowDirection = "epic-to-cerner" | "cerner-to-epic";
export type FlowStage = 0 | 1 | 2 | 3;

export type FlowResource = {
  id: string;
  kind: string;
  epic: string;
  cerner: string;
  value: string;
  code: string;
};

export const DEFAULT_FLOW: FlowResource[] = [
  { id: "patient", kind: "Patient", epic: "Patient Demographics", cerner: "Person", value: "Synthetic patient", code: "US Core" },
  { id: "obs", kind: "Observation", epic: "Results Review", cerner: "Flowsheet", value: "NT-proBNP 1,646.7 pg/mL", code: "LOINC 33762-6" },
  { id: "med", kind: "MedicationRequest", epic: "Medication List", cerner: "Medication Profile", value: "lisinopril 20 mg", code: "RxNorm 314077" },
  { id: "fax", kind: "DocumentReference", epic: "Media Manager", cerner: "Clinical Notes", value: "Referral fax · 5 pages", code: "LOINC 57133-1" },
];

const STAGES = ["Source", "Identity Gate", "FHIR R4 Normalize", "Destination"] as const;
const STAGE_MS = [900, 1900, 1900, 0];

/** Drives the four transfer stages. */
export function useTransferFlow(onStage?: (s: FlowStage) => void) {
  const [stage, setStage] = useState<FlowStage>(0);
  const [running, setRunning] = useState(false);
  const [run, setRun] = useState(0);
  const timers = useRef<number[]>([]);
  const cb = useRef(onStage);
  useEffect(() => {
    cb.current = onStage;
  });
  const clear = useCallback(() => {
    for (const t of timers.current) window.clearTimeout(t);
    timers.current = [];
  }, []);
  useEffect(() => clear, [clear]);

  const go = useCallback((s: FlowStage) => {
    setStage(s);
    cb.current?.(s);
  }, []);

  const start = useCallback(() => {
    clear();
    setRun((n) => n + 1);
    if (prefersReducedMotion()) {
      go(3);
      setRunning(false);
      return;
    }
    setRunning(true);
    go(0);
    let at = 0;
    for (const s of [1, 2, 3] as FlowStage[]) {
      at += STAGE_MS[s - 1]!;
      timers.current.push(
        window.setTimeout(() => {
          go(s);
          if (s === 3) setRunning(false);
        }, at),
      );
    }
  }, [clear, go]);

  const jump = useCallback(
    (s: FlowStage) => {
      clear();
      setRunning(false);
      setStage(s);
    },
    [clear],
  );

  return { stage, running, run, start, jump };
}

/** Calls `fn` once when the element first scrolls into view. */
export function useInViewOnce<T extends HTMLElement>(fn: () => void, enabled = true, threshold = 0.35) {
  const ref = useRef<T | null>(null);
  const cb = useRef(fn);
  const fired = useRef(false);
  useEffect(() => {
    cb.current = fn;
  });
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || fired.current || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (fired.current || !entries.some((e) => e.isIntersecting)) return;
        fired.current = true;
        io.disconnect();
        cb.current();
      },
      { threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [enabled, threshold]);
  return ref;
}

export function TransferFlow({
  direction,
  stage,
  run,
  resources = DEFAULT_FLOW,
  total,
}: {
  direction: FlowDirection;
  stage: FlowStage;
  run: number;
  resources?: FlowResource[];
  total: number;
}) {
  const reverse = direction === "cerner-to-epic";
  const src = reverse ? "Cerner" : "Epic";
  const dst = reverse ? "Epic" : "Cerner";
  const root = useRef<HTMLDivElement | null>(null);
  const prev = useRef(new Map<string, { x: number; y: number }>());

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const o = el.getBoundingClientRect();
    const next = new Map<string, { x: number; y: number }>();
    const reduced = prefersReducedMotion() || stage === 0;
    el.querySelectorAll<HTMLElement>("[data-flow-card]").forEach((c, i) => {
      for (const a of c.getAnimations()) if (a.id === "tf-move") a.cancel();
      const r = c.getBoundingClientRect();
      const pos = { x: r.left - o.left, y: r.top - o.top };
      const id = c.dataset.flowCard!;
      next.set(id, pos);
      const p = prev.current.get(id);
      if (!p || reduced) return;
      const dx = p.x - pos.x;
      const dy = p.y - pos.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      c.animate(
        [
          { transform: `translate(${dx}px, ${dy}px)` },
          { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 10}px) scale(1.03)`, offset: 0.5 },
          { transform: "translate(0, 0)" },
        ],
        { id: "tf-move", duration: 720, delay: i * 90, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" },
      );
    });
    prev.current = next;
  }, [stage, direction, run]);

  const icons = [TransferDuotoneIcon, ShieldDuotoneIcon, ChartDuotoneIcon, SidebarDuotoneIcon];
  const titles = [src === "Epic" ? "Epic Hyperspace" : "Oracle Health (Cerner)", "Identity Gate", "FHIR R4 Normalize", dst === "Epic" ? "Epic Hyperspace" : "Oracle Health (Cerner)"];
  const subs = ["Outbound bundle", "MRN + DOB per page", "Codes and field mapping", "Reconciled chart"];

  return (
    <div ref={root} className="tf" data-stage={stage} data-dir={direction} data-testid="transfer-flow">
      <div className="tf-progress" aria-hidden="true">
        <span className="tf-progress-fill" />
      </div>
      <ol className="tf-lanes" aria-label="Transfer transformation">
        {STAGES.map((name, i) => {
          const Icon = icons[i]!;
          const vendor = i === 0 ? src.toLowerCase() : i === 3 ? dst.toLowerCase() : "engine";
          return (
            <li
              key={name}
              className="tf-lane"
              data-lane={i}
              data-vendor={vendor}
              data-active={stage === i ? "true" : "false"}
              data-done={stage > i ? "true" : "false"}
            >
              <div className="tf-lane-head">
                <Icon />
                <span className="tf-lane-copy">
                  <span className="tf-lane-title">{titles[i]}</span>
                  <span className="tf-lane-sub">{subs[i]}</span>
                </span>
                {stage > i && (
                  <span className="tf-lane-check" aria-hidden="true">
                    <CheckGlyph animated />
                  </span>
                )}
              </div>

              {i === 3 && (
                <div className="tf-landed">
                  <span className="tf-landed-num" data-testid="flow-landed">
                    <RollingCounter value={stage === 3 ? total.toLocaleString("en-US") : "0"} />
                  </span>
                  <span className="tf-lane-sub">of {total.toLocaleString("en-US")} resources</span>
                </div>
              )}

              <ul className="tf-cards">
                {stage === i &&
                  resources.map((r) => {
                    const from = reverse ? r.cerner : r.epic;
                    const to = reverse ? r.epic : r.cerner;
                    const mapped = stage >= 2;
                    return (
                      <li key={r.id} className="tf-card" data-flow-card={r.id} data-testid={"flow-card-" + r.id}>
                        <span className="tf-card-kind">{r.kind}</span>
                        <span className="tf-card-field">
                          {stage === 2 ? (
                            <>
                              <span className="tf-from">{from}</span>
                              <span className="tf-to">{to}</span>
                            </>
                          ) : (
                            <span>{mapped ? to : from}</span>
                          )}
                        </span>
                        <span className="tf-card-value">{r.value}</span>
                        {stage === 1 && (
                          <span className="tf-tag tf-tag-ok">
                            <CheckGlyph animated /> Identity matched
                          </span>
                        )}
                        {mapped && <span className="tf-tag tf-code">{r.code}</span>}
                      </li>
                    );
                  })}
                {stage !== i && stage < i &&
                  resources.map((r) => (
                    <li key={"ghost-" + r.id} className="tf-ghost" aria-hidden="true">{r.kind}</li>
                  ))}
                {stage > i && i !== 1 && (
                  <li className="tf-passed">{i === 0 ? "Bundle sent" : "Coded and remapped"}</li>
                )}
                {i === 0 && stage === 0 && (
                  <li className="tf-card tf-card-page" data-flow-card="page4">
                    <span className="tf-card-kind">Fax page 4</span>
                    <span className="tf-card-value">MRN 849298</span>
                  </li>
                )}
                {i === 1 && stage >= 1 && (
                  <li className="tf-quarantine" data-flow-card="page4" data-testid="flow-quarantine">
                    <span className="tf-card-kind">Quarantine</span>
                    <span className="tf-card-field">Fax page 4 rejected</span>
                    <span className="tf-card-value">DOB 1961-03-22 · MRN 849298</span>
                  </li>
                )}
              </ul>

              {i === 3 && stage === 3 && (
                <span className="hp-status-pill hp-status-verified ms-badge-in tf-verified" data-testid="flow-verified">
                  <span className="hp-dot hp-dot-green" aria-hidden="true" />
                  Verified in {dst}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
