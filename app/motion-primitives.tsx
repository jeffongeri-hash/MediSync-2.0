"use client";

import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

export function RollingCounter({
  value,
  className = "",
  ariaLabel,
}: {
  value: string;
  className?: string;
  ariaLabel?: string;
}) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => setArmed(true));
    return () => window.cancelAnimationFrame(id);
  }, []);

  let digitOrdinal = 0;

  return (
    <span
      className={className ? `ms-roll-counter ${className}` : "ms-roll-counter"}
      aria-label={ariaLabel ?? value}
    >
      <span className="sr-only">{value}</span>
      <span className="ms-roll-visual" aria-hidden="true">
        {Array.from(value).map((ch, idx) => {
          if (ch >= "0" && ch <= "9") {
            const stagger = String(digitOrdinal % 6);
            digitOrdinal += 1;
            return (
              <span key={`d-${idx}`} className="ms-roll-slot">
                <span
                  className="ms-roll-strip"
                  data-digit={armed ? ch : "0"}
                  data-stagger={stagger}
                >
                  {DIGITS.map((d) => (
                    <span key={d} className="ms-roll-num">
                      {d}
                    </span>
                  ))}
                </span>
              </span>
            );
          }
          return (
            <span key={`s-${idx}`} className="ms-roll-sep">
              {ch}
            </span>
          );
        })}
      </span>
    </span>
  );
}

/**
 * CSP-safe variable-width sliding pill indicator using the Web Animations API
 * (zero inline style="..." attributes).
 */
export function SlidingPillTrack({
  activeKey,
  className,
  ariaLabel,
  children,
}: {
  activeKey: string;
  className: string;
  ariaLabel: string;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const [ready, setReady] = useState(false);
  const prevRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    const container = containerRef.current;
    const thumb = thumbRef.current;
    if (!container || !thumb || typeof thumb.animate !== "function") return;

    const update = (animateMove: boolean) => {
      const activeEl = container.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!activeEl) return;

      const next = {
        left: activeEl.offsetLeft,
        top: activeEl.offsetTop,
        width: activeEl.offsetWidth,
        height: activeEl.offsetHeight,
      };
      if (next.width === 0 || next.height === 0) return;

      const prev = prevRectRef.current;
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

      const toFrame = {
        transform: `translate(${next.left}px, ${next.top}px)`,
        width: `${next.width}px`,
        height: `${next.height}px`,
      };

      if (animateMove && prev && !reduced) {
        const fromFrame = {
          transform: `translate(${prev.left}px, ${prev.top}px)`,
          width: `${prev.width}px`,
          height: `${prev.height}px`,
        };
        thumb.animate([fromFrame, toFrame], {
          duration: 340,
          easing: "cubic-bezier(0.32, 1.24, 0.44, 1)",
          fill: "forwards",
        });
      } else {
        thumb.animate([toFrame, toFrame], {
          duration: 1,
          fill: "forwards",
        });
      }

      prevRectRef.current = next;
      setReady(true);
    };

    update(Boolean(prevRectRef.current));

    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => update(false));
    ro.observe(container);
    return () => ro.disconnect();
  }, [activeKey]);

  return (
    <div
      ref={containerRef}
      className={`${className} ms-pill-track`}
      role="tablist"
      aria-label={ariaLabel}
      data-pill-ready={ready ? "true" : "false"}
    >
      <span ref={thumbRef} className="ms-pill-floating-thumb" aria-hidden="true" />
      {children}
    </div>
  );
}

export function ClinicalProcessingIndicator({
  label = "Verifying FHIR R4 sources & safety hard-route…",
  sub = "Checking deterministic rules before clinical synthesis",
}: {
  label?: string;
  sub?: string;
}) {
  return (
    <div
      className="sb-processing"
      role="status"
      aria-live="polite"
      data-testid="sidebar-processing-indicator"
    >
      <span className="sb-wave" aria-hidden="true">
        <span className="sb-wave-bar sb-wave-bar-1" />
        <span className="sb-wave-bar sb-wave-bar-2" />
        <span className="sb-wave-bar sb-wave-bar-3" />
        <span className="sb-wave-bar sb-wave-bar-4" />
        <span className="sb-wave-bar sb-wave-bar-5" />
      </span>
      <span className="sb-processing-copy">
        <span className="sb-processing-title">{label}</span>
        <span className="sb-processing-sub">{sub}</span>
      </span>
    </div>
  );
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

type FlipBox = { left: number; top: number; width: number; height: number };

/**
 * CSP-safe FLIP: every [data-flip] descendant of the returned ref glides from its previous
 * position and size to the new one whenever `layoutKey` changes. Web Animations only.
 */
export function useFlipLayout<T extends HTMLElement>(layoutKey: string) {
  const ref = useRef<T | null>(null);
  const boxes = useRef(new Map<string, FlipBox>());
  const lastKey = useRef(layoutKey);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const els = [...root.querySelectorAll<HTMLElement>("[data-flip]")];
    const running = els.flatMap((el) => (el.getAnimations?.() ?? []).filter((x) => x.id === "ms-flip"));
    const changed = lastKey.current !== layoutKey;
    if (!changed && running.length > 0) return;
    for (const x of running) x.cancel();
    const origin = root.getBoundingClientRect();
    const next = new Map<string, FlipBox>();
    for (const el of els) {
      const parent = el.parentElement?.closest<HTMLElement>("[data-flip]");
      const base = parent && root.contains(parent) ? parent.getBoundingClientRect() : origin;
      const r = el.getBoundingClientRect();
      next.set(el.dataset.flip!, { left: r.left - base.left, top: r.top - base.top, width: r.width, height: r.height });
    }
    if (changed && !prefersReducedMotion()) {
      for (const el of els) {
        const id = el.dataset.flip!;
        const prev = boxes.current.get(id);
        const box = next.get(id)!;
        if (!prev || typeof el.animate !== "function") continue;
        const dx = prev.left - box.left;
        const dy = prev.top - box.top;
        const dw = Math.abs(prev.width - box.width);
        const dh = Math.abs(prev.height - box.height);
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && dw < 1 && dh < 1) continue;
        const from: Keyframe = { transform: `translate(${dx}px, ${dy}px)`, overflow: "clip" };
        const to: Keyframe = { transform: "translate(0px, 0px)", overflow: "clip" };
        if (dh >= 1) {
          from.height = `${prev.height}px`;
          to.height = `${box.height}px`;
        }
        if (dw >= 1) {
          from.width = `${prev.width}px`;
          to.width = `${box.width}px`;
        }
        el.animate([from, to], { id: "ms-flip", duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
      }
    }
    boxes.current = next;
    lastKey.current = layoutKey;
  });

  return ref;
}

export function CheckGlyph({ animated = false }: { animated?: boolean }) {
  return (
    <svg className="tp-btn-check" viewBox="0 0 20 20" aria-hidden="true">
      <path
        className={animated ? "tp-btn-check-path" : undefined}
        d="M4.5 10.4 8.2 14.1 15.8 6.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Morphing "Insert into note" action: press → spinner → ✓ Inserted. */
export function InsertNoteAction({
  onInsert,
  tone = "primary",
  autoRun = false,
}: {
  onInsert?: () => void;
  tone?: "primary" | "quiet";
  autoRun?: boolean;
}) {
  const [state, setState] = useState<"idle" | "running" | "verified">("idle");
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  function run() {
    if (state !== "idle") return;
    const done = () => {
      setState("verified");
      onInsert?.();
    };
    if (prefersReducedMotion()) return done();
    setState("running");
    timer.current = window.setTimeout(done, 700);
  }

  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  });
  useEffect(() => {
    if (!autoRun) return;
    const id = window.setTimeout(() => runRef.current(), 0);
    return () => window.clearTimeout(id);
  }, [autoRun]);

  return (
    <button
      type="button"
      className="tp-run-btn-morph ms-insert"
      data-state={state}
      data-tone={tone}
      aria-disabled={state !== "idle"}
      onClick={run}
      data-testid="insert-note-btn"
    >
      {state === "running" && <span className="tp-btn-spinner" aria-hidden="true" />}
      {state === "verified" && <CheckGlyph animated />}
      <span key={state} className="tp-btn-label">
        {state === "idle" ? "Insert into note" : state === "running" ? "Inserting…" : "Inserted"}
      </span>
    </button>
  );
}

export function Skeleton({ lines = 3, label = "Loading", testId }: { lines?: number; label?: string; testId?: string }) {
  return (
    <div className="ms-skeleton" role="status" aria-label={label} data-testid={testId}>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="ms-skel-line" aria-hidden="true" />
      ))}
    </div>
  );
}

export function EmptyState({ title, detail, testId }: { title: string; detail: string; testId?: string }) {
  return (
    <div className="ms-empty" data-testid={testId}>
      <span className="ms-empty-mark" aria-hidden="true">
        <CheckGlyph />
      </span>
      <span className="ms-empty-copy">
        <span className="ms-empty-title">{title}</span>
        <span className="ms-empty-detail">{detail}</span>
      </span>
    </div>
  );
}

export function ErrorState({ detail, onRetry }: { detail: string; onRetry: () => void }) {
  return (
    <div className="ms-error" role="alert" data-testid="sidebar-error">
      <span className="ms-error-title">Couldn&apos;t reach the clinical sidebar</span>
      <span className="ms-error-detail">{detail}</span>
      <button type="button" className="ms-quiet-btn" onClick={onRetry} data-testid="sidebar-retry-btn">
        Try again
      </button>
    </div>
  );
}
