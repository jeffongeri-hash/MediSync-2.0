"use client";
// Live step-by-step view of one transfer on /demo. The settled state of every step comes from the stored transfer
// jobs (the dry run and its delivery). While a dry run or a send is in flight, the form's pending state drives an
// animated pass through the stages that request performs, and the elapsed time is shown.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";

export type PendingKind = "dry" | "send" | null;

const PendingCtx = createContext<{ pending: PendingKind; setPending: (p: PendingKind) => void }>({
  pending: null,
  setPending: () => {},
});

export function TransferProgressProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingKind>(null);
  return <PendingCtx.Provider value={{ pending, setPending }}>{children}</PendingCtx.Provider>;
}

/** Place inside a <form>; reports that form's pending state to the progress view. */
export function PendingProbe({ kind }: { kind: "dry" | "send" }) {
  const { pending } = useFormStatus();
  const { setPending } = useContext(PendingCtx);
  useEffect(() => {
    if (!pending) return;
    setPending(kind);
    return () => setPending(null);
  }, [pending, kind, setPending]);
  return null;
}

/** Disables and relabels its submit button while the form is pending. */
export function SubmitButton({
  children,
  busyLabel,
  className = "button",
}: {
  children: ReactNode;
  busyLabel: string;
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button className={className} type="submit" disabled={pending} aria-busy={pending}>
      {pending ? (
        <>
          <span className="tp-spinner" aria-hidden="true" /> {busyLabel}
        </>
      ) : (
        children
      )}
    </button>
  );
}

export type StepState = "pending" | "active" | "waiting" | "done" | "failed";

export type PipelineInput = {
  patientName: string;
  sourceSystem: string | null;
  targetProfile: string | null;
  dry: null | {
    ok: boolean;
    status: string;
    selected: number | null;
    exported: number | null;
    excluded: number | null;
    completeness: number | null;
    seconds: number | null;
  };
  delivery: null | {
    ok: boolean;
    target: string;
    created: number;
    httpStatus: number | null;
  };
  canApprove: boolean;
};

const TITLES = [
  "Read source chart",
  "Translate to FHIR R4 / US Core",
  "Verify element fidelity",
  "Clinician approval",
  "Deliver to destination EHR",
];

const STATE_LABEL: Record<StepState, string> = {
  pending: "Pending",
  active: "In progress",
  waiting: "Waiting for you",
  done: "Done",
  failed: "Failed",
};

const pct = (n: number | null) => (n === null ? "–" : `${(n * 100).toFixed(1)}%`);

function settled(p: PipelineInput): { states: StepState[]; notes: string[]; progress: number } {
  const states: StepState[] = ["pending", "pending", "pending", "pending", "pending"];
  const notes = [
    p.sourceSystem ? `${p.patientName} · ${p.sourceSystem}` : "Pick a patient and run a dry run",
    p.targetProfile ? `Mapped to ${p.targetProfile}` : "Map codes, units and fields",
    "Compare every source element with the bundle",
    "A provider reviews the fidelity report",
    "Send exactly the approved bundle",
  ];
  let progress = 0;
  if (!p.dry) {
    states[0] = "active";
    notes[0] = "Ready: pick a patient and run a dry run";
    return { states, notes, progress };
  }
  const d = p.dry;
  if (!d.ok) {
    states[0] = "done";
    states[1] = "failed";
    notes[1] = `Dry run ${d.status.toLowerCase()}`;
    return { states, notes, progress: 20 };
  }
  states[0] = states[1] = states[2] = "done";
  notes[0] = `${p.patientName}${p.sourceSystem ? ` · ${p.sourceSystem}` : ""}`;
  notes[1] = `${d.exported ?? "–"} of ${d.selected ?? "–"} resources in ${p.targetProfile ?? "US Core"}`;
  notes[2] = `${pct(d.completeness)} of source elements kept or changed${
    d.excluded ? ` · ${d.excluded} excluded` : " · 0 excluded"
  }`;
  progress = 60;
  if (p.delivery?.ok) {
    states[3] = "done";
    states[4] = "done";
    notes[3] = "Approved by the provider";
    notes[4] = `${p.delivery.created} resources created in ${p.delivery.target}${
      p.delivery.httpStatus ? ` (HTTP ${p.delivery.httpStatus})` : ""
    }`;
    progress = 100;
  } else if (p.delivery) {
    states[3] = "done";
    states[4] = "failed";
    notes[3] = "Approved by the provider";
    notes[4] = `Not delivered to ${p.delivery.target}`;
    progress = 80;
  } else if (p.canApprove) {
    states[3] = "waiting";
    notes[3] = "Review the results below, then approve and send";
  } else {
    notes[3] = "No receiving EHR configured";
  }
  return { states, notes, progress };
}

function StepIcon({ state, n }: { state: StepState; n: number }) {
  if (state === "done")
    return (
      <span className="tp-icon" aria-hidden="true">
        <svg viewBox="0 0 20 20" width="18" height="18">
          <path
            d="M4.5 10.5l3.5 3.5 7.5-8"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  if (state === "active")
    return (
      <span className="tp-icon" aria-hidden="true">
        <span className="tp-spinner" />
      </span>
    );
  if (state === "failed")
    return (
      <span className="tp-icon" aria-hidden="true">
        !
      </span>
    );
  return (
    <span className="tp-icon" aria-hidden="true">
      {n}
    </span>
  );
}

export function TransferPipeline(input: PipelineInput) {
  const { pending } = useContext(PendingCtx);
  const [tick, setTick] = useState(0);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!pending) return;
    const start = performance.now();
    const reset = window.setTimeout(() => {
      setTick(0);
      setElapsed(0);
    }, 0);
    const advance = window.setInterval(() => setTick((t) => t + 1), 650);
    const clock = window.setInterval(() => setElapsed((performance.now() - start) / 1000), 100);
    return () => {
      window.clearTimeout(reset);
      window.clearInterval(advance);
      window.clearInterval(clock);
    };
  }, [pending]);

  let { states, notes, progress } = settled(input);
  let headline: string;
  let live = false;

  if (pending === "dry") {
    live = true;
    const active = Math.min(tick, 2);
    states = [0, 1, 2, 3, 4].map((i) =>
      i < active ? "done" : i === active ? "active" : "pending",
    );
    notes = [
      active === 0 ? "Reading the stored source records…" : "Source chart loaded",
      active < 1
        ? "Map codes, units and fields"
        : active === 1
          ? "Mapping to a US Core 6.1.0 bundle…"
          : "US Core bundle built",
      active < 2 ? "Compare every source element with the bundle" : "Diffing every source element…",
      "A provider reviews the fidelity report",
      "Send exactly the approved bundle",
    ];
    progress = 8 + active * 17;
    headline = `Dry run in progress · ${TITLES[active]}`;
  } else if (pending === "send") {
    live = true;
    states = ["done", "done", "done", "done", "active"];
    notes[3] = "Approved by the provider";
    notes[4] = "Rebuilding the approved bundle and sending it…";
    progress = 88;
    headline = "Sending the approved bundle to the destination EHR";
  } else if (input.delivery?.ok) {
    headline = `Transfer complete · delivered to ${input.delivery.target}`;
  } else if (input.delivery) {
    headline = `Delivery to ${input.delivery.target} failed`;
  } else if (input.dry?.ok) {
    headline = input.canApprove
      ? "Dry run complete · waiting for clinician approval"
      : "Dry run complete";
  } else if (input.dry) {
    headline = "Dry run failed";
  } else {
    headline = "Ready to start a transfer";
  }

  const doneCount = states.filter((s) => s === "done").length;

  return (
    <div className={`tp${live ? " tp-live" : ""}`} data-testid="transfer-progress">
      <div className="tp-head">
        <div>
          <p className="eyebrow">Transfer progress</p>
          <p className="tp-headline" aria-live="polite">
            {headline}
            {live ? <span className="tp-elapsed"> · {elapsed.toFixed(1)}s</span> : null}
            {!live && input.dry?.ok && input.dry.seconds !== null ? (
              <span className="tp-elapsed"> · dry run took {input.dry.seconds.toFixed(1)}s</span>
            ) : null}
          </p>
        </div>
        <p className="tp-count">
          <strong>{progress}%</strong>
          <span>
            {doneCount} of {states.length} steps done
          </span>
        </p>
      </div>
      <progress
        className="tp-bar"
        aria-label="Overall transfer progress"
        max={100}
        value={progress}
      />
      <ol className="tp-steps" aria-label="Transfer stages">
        {states.map((s, i) => (
          <li
            key={TITLES[i]}
            className={`tp-step tp-${s}`}
            aria-current={s === "active" || s === "waiting" ? "step" : undefined}
          >
            <div className="tp-node">
              <StepIcon state={s} n={i + 1} />
            </div>
            <div className="tp-text">
              <span className="tp-title">
                {i + 1}. {TITLES[i]}
              </span>
              <span className={`tp-state tp-state-${s}`}>{STATE_LABEL[s]}</span>
              <span className="tp-note">{notes[i]}</span>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
