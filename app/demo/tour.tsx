"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "../motion-primitives";
import { ShieldDuotoneIcon } from "../site-icons";
import type { SafetyPanelView } from "@/lib/safety-panel/fhir-adapter";
import "./tour.css";

export type TourPhase = "idle" | "typing" | "checking" | "sources" | "streaming" | "conflict" | "inserting" | "note" | "done";

export type TourScript = {
  question: string;
  reset: () => void;
  type: (text: string) => void;
  ask: () => Promise<void>;
  citations: () => string[];
  highlight: (id: string | null) => void;
  insert: () => void;
  openNote: () => void;
};

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

/** Guided walkthrough of one assistant turn. Any manual interaction should call `stop`. */
export function useTour(script: TourScript) {
  const [phase, setPhase] = useState<TourPhase>("idle");
  const [run, setRun] = useState(0);
  const gen = useRef(0);
  const ref = useRef(script);
  useEffect(() => {
    ref.current = script;
  });
  useEffect(
    () => () => {
      gen.current++;
    },
    [],
  );

  const stop = useCallback(() => {
    gen.current++;
    setPhase((p) => (p === "idle" ? p : "done"));
  }, []);

  const play = useCallback(async () => {
    const id = ++gen.current;
    const live = () => gen.current === id;
    const wait = async (ms: number) => {
      await sleep(ms);
      return live();
    };
    const s = () => ref.current;
    setRun((n) => n + 1);
    s().reset();
    if (prefersReducedMotion()) {
      setPhase("done");
      if (!(await wait(30))) return;
      await s().ask();
      return;
    }
    setPhase("typing");
    if (!(await wait(250))) return;
    const q = s().question;
    for (let i = 1; i <= q.length; i++) {
      s().type(q.slice(0, i));
      if (!(await wait(38))) return;
    }
    if (!(await wait(300))) return;
    setPhase("checking");
    const asked = s().ask();
    if (!(await wait(1600))) return;
    setPhase("sources");
    await asked;
    if (!(await wait(1100))) return;
    setPhase("streaming");
    const cites = s().citations().slice(0, 3);
    for (const c of cites) {
      if (!(await wait(650))) return;
      s().highlight(c);
    }
    if (!(await wait(cites.length ? 700 : 1400))) return;
    s().highlight(null);
    setPhase("conflict");
    if (!(await wait(2600))) return;
    setPhase("inserting");
    s().insert();
    if (!(await wait(1300))) return;
    setPhase("note");
    s().openNote();
    if (!(await wait(1800))) return;
    setPhase("done");
  }, []);

  const active = phase !== "idle" && phase !== "done";
  return { phase, run, play, stop, active };
}

const STEP_LABEL: Partial<Record<TourPhase, [number, string]>> = {
  typing: [1, "Asking the chart"],
  checking: [2, "Checking records"],
  sources: [3, "Finding sources"],
  streaming: [4, "Citing the answer"],
  conflict: [5, "Running safety checks"],
  inserting: [6, "Writing to the note"],
  note: [6, "Writing to the note"],
};

export function TourSteps({ phase }: { phase: TourPhase }) {
  const s = STEP_LABEL[phase];
  if (!s) return null;
  return (
    <div className="tr-steps" data-step={s[0]} data-testid="tour-steps">
      <span className="tr-steps-track" aria-hidden="true"><span /></span>
      <span>Step {s[0]} of 6 · {s[1]}</span>
    </div>
  );
}

export function TourReplay({ onReplay, active }: { onReplay: () => void; active: boolean }) {
  return (
    <button type="button" className="ms-quiet-btn tr-replay" onClick={onReplay} data-testid="tour-replay">
      {active ? "Restart tour" : "Replay tour"}
    </button>
  );
}

export function TourChecking({ total, phase }: { total: number; phase: TourPhase }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (phase !== "checking") return;
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / 1300);
      setN(Math.round(total * (1 - Math.pow(1 - p, 2))));
      if (p < 1) raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [phase, total]);
  return (
    <div className="tr-check" data-testid="tour-checking">
      <span className="ms-wave" aria-hidden="true">
        <span /><span /><span /><span /><span />
      </span>
      <span>
        Checking <span className="tr-count">{phase === "checking" ? n : total}</span> of {total.toLocaleString("en-US")} FHIR resources
      </span>
    </div>
  );
}

export function TourSources({ sources }: { sources: { id: string; label: string }[] }) {
  if (!sources.length) return null;
  return (
    <ul className="tr-sources" aria-label="Sources found" data-testid="tour-sources">
      {sources.slice(0, 4).map((s) => (
        <li key={s.id} className="tr-source">
          {s.label}
        </li>
      ))}
    </ul>
  );
}

export type TourConflict = { title: string; ok?: boolean; rows: { name: string; detail: string }[] };

export function tourConflict(panel: SafetyPanelView): TourConflict {
  const factsOf = (x: SafetyPanelView["medications"]["conflicts"][number]) =>
    [x.current, ...x.others].filter((f): f is NonNullable<typeof f> => Boolean(f));
  const c = panel.medications.conflicts.find((x) => factsOf(x).length > 1) ?? panel.medications.conflicts[0];
  const row = (f: { text: string; date: string; source: string }) => ({ name: f.text, detail: f.date || f.source });
  if (c) {
    const rows = factsOf(c).slice(0, 2).map(row);
    if (rows.length < 2) rows.push({ name: c.current ? "On hold" : "Not on the newest list", detail: c.drug });
    return { title: `Medication conflict · ${c.drug}`, rows };
  }
  const allergy = panel.allergies.facts[0];
  const meds = panel.medications.list.slice(0, allergy ? 1 : 2);
  return {
    title: "No medication conflicts",
    ok: true,
    rows: [...(allergy ? [allergy] : []), ...meds].map(row),
  };
}

export function TourConflictLink({ conflict }: { conflict: TourConflict }) {
  return (
    <div className="tr-conflict" data-testid="tour-conflict" data-ok={conflict.ok ? "true" : "false"}>
      <span className={`hp-status-pill ${conflict.ok ? "hp-status-verified" : "hp-status-blocked"} tr-pulse`}>
        <span className={`hp-dot ${conflict.ok ? "hp-dot-green" : "hp-dot-red"}`} aria-hidden="true" />
        {conflict.title}
      </span>
      <ul className="tr-meds">
        {conflict.rows.slice(0, 2).map((r) => (
          <li key={r.name + r.detail} className="tr-med">
            <ShieldDuotoneIcon />
            <span className="tr-med-name">{r.name}</span>
            <span className="tr-med-detail">{r.detail}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
