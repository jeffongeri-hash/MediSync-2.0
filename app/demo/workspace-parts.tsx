"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { prefersReducedMotion, RollingCounter, useFlipLayout } from "../motion-primitives";
import { StatusPill, type StatusTone } from "../site-icons";

export type Kpi = {
  id: string;
  label: string;
  value: string;
  unit?: string;
  chip: string;
  tone: StatusTone;
  meter: { kind: "bars"; levels: number[] } | { kind: "dots"; filled: number; total: number; blocked?: number };
  note?: string;
};

function KpiMeter({ meter }: { meter: Kpi["meter"] }) {
  if (meter.kind === "dots") {
    return (
      <span className="wk-dots" aria-hidden="true">
        {Array.from({ length: meter.total }, (_, i) => (
          <span
            key={i}
            className="wk-dot"
            data-on={i === meter.blocked ? "blocked" : i < meter.filled || (meter.blocked !== undefined && i <= meter.filled) ? "true" : "false"}
          />
        ))}
      </span>
    );
  }
  if (meter.levels.length < 2) return null;
  const max = Math.max(1, ...meter.levels);
  return (
    <svg className="wk-bars" viewBox="0 0 64 24" aria-hidden="true">
      {meter.levels.slice(0, 8).map((l, i, arr) => {
        const h = Math.max(3, Math.round((l / max) * 24));
        return <rect key={i} x={i * 8} y={24 - h} width="5" height={h} rx="2.5" data-lead={i === arr.length - 1 ? "true" : "false"} />;
      })}
    </svg>
  );
}

export function KpiRow({ items }: { items: Kpi[] }) {
  return (
    <div className="wk-kpis" role="list" aria-label="Chart key metrics">
      {items.map((k) => (
        <div key={k.id} className="wk-kpi" role="listitem" data-flip={"kpi-" + k.id} data-testid={"kpi-" + k.id} title={k.note}>
          <span className="wk-label">{k.label}</span>
          <span className="wk-kpi-row">
            <span className="wk-kpi-value">
              <RollingCounter value={k.value} />
              {k.unit && <span className="wk-kpi-unit">{k.unit}</span>}
            </span>
            <KpiMeter meter={k.meter} />
          </span>
          <span className="wk-chip" data-tone={k.tone}>{k.chip}</span>
        </div>
      ))}
    </div>
  );
}

export type ResourceSegment = {
  id: "labs" | "meds" | "allergies" | "notes" | "quarantined";
  label: string;
  count: number;
  rows: { title: string; detail: string; citeId?: string }[];
};

function Segment({ seg, weight }: { seg: ResourceSegment; weight: number }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const prev = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.animate !== "function") return;
    const from = prev.current ?? weight;
    for (const a of el.getAnimations()) a.cancel();
    el.animate([{ flexGrow: from }, { flexGrow: weight }], {
      duration: prev.current === null || prefersReducedMotion() ? 1 : 560,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      fill: "forwards",
    });
    prev.current = weight;
  }, [weight]);
  return <span ref={ref} className="wk-seg" data-seg={seg.id} data-count={seg.count} />;
}

export function ResourceMeter({
  segments,
  onCite,
}: {
  segments: ResourceSegment[];
  onCite: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const total = segments.reduce((n, s) => n + s.count, 0);
  return (
    <div className="wk-meter" data-open={open ? "true" : "false"} data-testid="resource-meter">
      <button
        type="button"
        className="wk-meter-btn"
        aria-expanded={open}
        aria-controls="resource-meter-rows"
        onClick={() => setOpen((v) => !v)}
        data-testid="resource-meter-toggle"
      >
        <span className="wk-meter-head">
          <span className="wk-title">Reconciled resources</span>
          <span className="wk-label">
            <RollingCounter value={String(total)} /> · {open ? "Hide detail" : "Show detail"}
          </span>
        </span>
        <span className="wk-segbar" aria-hidden="true">
          {segments.map((s) => (
            // sqrt keeps small groups visible next to hundreds of observations
            <Segment key={s.id} seg={s} weight={s.count > 0 ? Math.max(1.2, Math.sqrt(s.count)) : 0} />
          ))}
        </span>
        <span className="wk-legend">
          {segments.map((s) => (
            <span key={s.id} className="wk-legend-item">
              <span className="wk-swatch" data-seg={s.id} aria-hidden="true" />
              {s.label} <RollingCounter value={String(s.count)} />
            </span>
          ))}
        </span>
      </button>
      <div id="resource-meter-rows" className="wk-meter-rows" hidden={!open}>
        {open &&
          segments.map((s) => (
            <div key={s.id} className="wk-meter-group" data-testid={"resource-group-" + s.id}>
              <div className="wk-meter-group-head">
                <span className="wk-legend-item">
                  <span className="wk-swatch" data-seg={s.id} aria-hidden="true" />
                  {s.label}
                </span>
                {s.id === "quarantined" ? (
                  <StatusPill tone="blocked">Blocked</StatusPill>
                ) : (
                  <span className="wk-label"><RollingCounter value={String(s.count)} /></span>
                )}
              </div>
              {s.rows.length === 0 ? (
                <p className="wk-label">None on file</p>
              ) : (
                <ul className="wk-list">
                  {s.rows.map((r, i) => (
                    <li key={r.title + i} className="wk-list-row">
                      {r.citeId ? (
                        <button type="button" className="wk-link" onClick={() => onCite(r.citeId!)}>{r.title}</button>
                      ) : (
                        <span className="wk-list-title">{r.title}</span>
                      )}
                      <span className="wk-label">{r.detail}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
      </div>
    </div>
  );
}

const PAGES = [1, 2, 3, 4, 5, 6];

/** Fans the page stack once, shortly after it first scrolls into view. */
export function useAutoVerify(onVerify: () => void, key: string) {
  const ref = useRef<HTMLDivElement | null>(null);
  const cb = useRef(onVerify);
  useEffect(() => {
    cb.current = onVerify;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    let t: number | undefined;
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      t = window.setTimeout(() => cb.current(), prefersReducedMotion() ? 0 : 350);
    }, { threshold: 0.6 });
    io.observe(el);
    return () => {
      io.disconnect();
      window.clearTimeout(t);
    };
  }, [key]);
  return ref;
}

/** Six referral pages: stacked until verified, then five fan out and Page 4 slides aside. */
export function PageStack({ verified }: { verified: boolean }) {
  const ref = useFlipLayout<HTMLDivElement>(verified ? "verified" : "stacked");
  return (
    <div ref={ref} className="wk-pages" data-state={verified ? "verified" : "stacked"} data-testid="page-stack">
      <ol className="wk-pages-track" aria-label="Referral fax pages">
        {PAGES.map((p) => (
          <li key={p} className="wk-page" data-page={p} data-flip={"page-" + p} data-blocked={verified && p === 4 ? "true" : "false"}>
            <span className="wk-page-num">{p}</span>
            <span className="wk-page-lines" aria-hidden="true" />
            <span className="wk-page-dot" aria-hidden="true" />
            <span className="sr-only">
              Page {p}: {verified ? (p === 4 ? "blocked" : "verified") : "not yet checked"}
            </span>
          </li>
        ))}
      </ol>
      <div className="wk-pages-status">
        {verified ? (
          <>
            <StatusPill tone="verified">5 verified</StatusPill>
            <span className="ms-badge-in">
              <StatusPill tone="blocked" testId="page-blocked-pill">Page 4 Blocked</StatusPill>
            </span>
          </>
        ) : (
          <span className="wk-label">6 pages waiting for the identity check</span>
        )}
      </div>
    </div>
  );
}
