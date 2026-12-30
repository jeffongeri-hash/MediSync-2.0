"use client";

import Link from "next/link";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { CheckMark } from "./app-icons";

const DIGITS = "0123456789".split("");
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const SPRING = "cubic-bezier(0.32, 1.24, 0.44, 1)";

export function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
  );
}

/** Odometer digits. The readable value is plain text; the rolling strip is decorative. */
export function Counter({ value }: { value: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const id = window.requestAnimationFrame(() => setArmed(true));
    return () => window.cancelAnimationFrame(id);
  }, []);
  return (
    <span className="au-counter">
      <span className="sr-only">{value}</span>
      <span className="au-counter-strip" aria-hidden="true">
        {Array.from(value).map((ch, i) =>
          ch >= "0" && ch <= "9" ? (
            <span key={i} className="au-digit">
              <span className="au-digit-col" data-digit={armed ? ch : "0"} data-i={i % 5}>
                {DIGITS.map((d) => (
                  <span key={d}>{d}</span>
                ))}
              </span>
            </span>
          ) : (
            <span key={i}>{ch}</span>
          ),
        )}
      </span>
    </span>
  );
}

/** Submit button that morphs into a busy state while its form is in flight. */
export function Submit({
  children,
  variant = "primary",
  name,
  value,
  current = false,
}: {
  children: ReactNode;
  variant?: "primary" | "quiet" | "accept" | "reject";
  name?: string;
  value?: string;
  current?: boolean;
}) {
  const { pending, data } = useFormStatus();
  const mine = pending && (!name || data?.get(name) === value);
  return (
    <button
      type="submit"
      className="au-btn"
      data-variant={variant}
      data-busy={mine ? "true" : undefined}
      data-current={current ? "true" : undefined}
      name={name}
      value={value}
      aria-disabled={pending || undefined}
      aria-busy={mine || undefined}
      onClick={(e) => {
        if (pending) e.preventDefault();
      }}
    >
      <span className="au-btn-mark" aria-hidden="true">
        {mine ? <span className="au-spin" /> : current ? <CheckMark /> : null}
      </span>
      <span className="au-btn-label">{children}</span>
    </button>
  );
}

/** Skeleton placeholder shown under a form's controls while that form is submitting. */
export function PendingSkeleton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  if (!pending) return null;
  return (
    <div className="au-pending">
      <p className="au-sub">{label}</p>
      <Skeleton lines={3} />
    </div>
  );
}

export function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="au-skeleton" role="status" aria-label="Working">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="au-skel" data-i={i % 3} />
      ))}
    </div>
  );
}

type Box = { x: number; y: number; h: number };

/**
 * FLIP layout for [data-flip] descendants. Positions persist in sessionStorage under `scope`,
 * so cards glide even when a server action remounts the page.
 */
function useFlip(ref: React.RefObject<HTMLElement | null>, scope: string, layoutKey: string) {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const store = `medisync-flip:${scope}`;
    const origin = root.getBoundingClientRect();
    const els = [...root.querySelectorAll<HTMLElement>("[data-flip]")].filter(
      (el) => el.offsetParent !== null,
    );
    const next: Record<string, Box> = {};
    for (const el of els) {
      const r = el.getBoundingClientRect();
      next[el.dataset.flip!] = { x: r.left - origin.left, y: r.top - origin.top, h: r.height };
    }
    let prev: { key: string; w: number; boxes: Record<string, Box> } | null = null;
    try {
      prev = JSON.parse(window.sessionStorage.getItem(store) ?? "null");
      window.sessionStorage.setItem(
        store,
        JSON.stringify({ key: layoutKey, w: Math.round(origin.width), boxes: next }),
      );
    } catch {
      prev = null;
    }
    if (!prev || prev.key === layoutKey || prev.w !== Math.round(origin.width) || reducedMotion())
      return;
    for (const el of els) {
      const a = prev.boxes[el.dataset.flip!];
      const b = next[el.dataset.flip!]!;
      if (!a) {
        el.animate([{ transform: "translateY(8px)" }, { transform: "none" }], {
          id: "au-flip",
          duration: 320,
          easing: EASE,
        });
        continue;
      }
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(a.h - b.h) < 1) continue;
      const from: Keyframe = { transform: `translate(${dx}px, ${dy}px)` };
      const to: Keyframe = { transform: "translate(0, 0)" };
      if (Math.abs(a.h - b.h) >= 1) {
        from.height = `${a.h}px`;
        to.height = `${b.h}px`;
        from.overflow = to.overflow = "clip";
      }
      el.animate([from, to], { id: "au-flip", duration: 460, easing: EASE });
    }
  }, [ref, scope, layoutKey]);
}

export function FlipGroup({
  scope,
  layoutKey,
  className,
  children,
}: {
  scope: string;
  layoutKey: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useFlip(ref, scope, layoutKey);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}

function useThumb(
  ref: React.RefObject<HTMLElement | null>,
  thumb: React.RefObject<HTMLElement | null>,
  key: string,
) {
  const last = useRef<Keyframe | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    const t = thumb.current;
    if (!box || !t || typeof t.animate !== "function") return;
    const place = (move: boolean) => {
      const el = box.querySelector<HTMLElement>('[data-on="true"]');
      if (!el || el.offsetWidth === 0) return;
      const to: Keyframe = {
        transform: `translate(${el.offsetLeft}px, ${el.offsetTop}px)`,
        width: `${el.offsetWidth}px`,
        height: `${el.offsetHeight}px`,
      };
      const from = move && last.current && !reducedMotion() ? last.current : to;
      for (const a of t.getAnimations()) a.cancel();
      t.animate([from, to], { duration: from === to ? 1 : 340, easing: SPRING, fill: "forwards" });
      last.current = to;
      box.dataset.thumb = "ready";
    };
    place(true);
    if (typeof ResizeObserver === "undefined") return;
    let first = true;
    const ro = new ResizeObserver(() => {
      if (first) {
        first = false;
        return;
      }
      place(false);
    });
    ro.observe(box);
    return () => ro.disconnect();
  }, [ref, thumb, key]);
}

/** Link-based segmented filter with a sliding thumb. */
export function SegmentLinks({
  label,
  items,
}: {
  label: string;
  items: { href: string; label: string; count?: number; on: boolean }[];
}) {
  const ref = useRef<HTMLElement | null>(null);
  const thumb = useRef<HTMLSpanElement | null>(null);
  useThumb(ref, thumb, items.find((i) => i.on)?.href ?? "");
  return (
    <nav ref={ref} className="au-segmented" aria-label={label}>
      <span ref={thumb} className="au-thumb" aria-hidden="true" />
      {items.map((i) => (
        <Link
          key={i.href}
          href={i.href}
          data-on={i.on ? "true" : "false"}
          aria-current={i.on ? "page" : undefined}
          scroll={false}
        >
          {i.label}
          {i.count !== undefined ? (
            <span className="au-count">{i.count.toLocaleString("en-US")}</span>
          ) : null}
        </Link>
      ))}
    </nav>
  );
}

/** Radio group styled as a segmented control. Works without JavaScript. */
export function SegmentRadios({
  name,
  legend,
  options,
  value,
  onChange,
}: {
  name: string;
  legend: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (v: string) => void;
}) {
  const ref = useRef<HTMLFieldSetElement | null>(null);
  const thumb = useRef<HTMLSpanElement | null>(null);
  useThumb(ref, thumb, value);
  return (
    <fieldset ref={ref} className="au-segmented">
      <legend className="sr-only">{legend}</legend>
      <span ref={thumb} className="au-thumb" aria-hidden="true" />
      {options.map((o) => (
        <label key={o.value} data-on={o.value === value ? "true" : "false"}>
          <input
            className="sr-only"
            type="radio"
            name={name}
            value={o.value}
            checked={o.value === value}
            onChange={() => onChange(o.value)}
          />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}

/**
 * Guided review list. Filters cards by their data-state and glides the rest into place.
 * Defaults to every card in source order.
 */
export function GuidedList({
  scope,
  layoutKey,
  filters,
  children,
}: {
  scope: string;
  layoutKey: string;
  filters: { id: string; label: string; count: number }[];
  children: ReactNode;
}) {
  const [filter, setFilter] = useState("all");
  const ref = useRef<HTMLDivElement | null>(null);
  const track = useRef<HTMLDivElement | null>(null);
  const thumb = useRef<HTMLSpanElement | null>(null);
  useThumb(track, thumb, filter);
  useFlip(ref, scope, `${filter}|${layoutKey}`);
  const shown = filters.find((f) => f.id === filter);
  return (
    <div className="au-guided">
      <div ref={track} className="au-segmented" role="group" aria-label="Show lines">
        <span ref={thumb} className="au-thumb" aria-hidden="true" />
        {filters.map((f) => (
          <button
            key={f.id}
            type="button"
            data-on={f.id === filter ? "true" : "false"}
            aria-pressed={f.id === filter}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
            <span className="au-count">{f.count}</span>
          </button>
        ))}
      </div>
      <div ref={ref} className="au-guided-list" data-filter={filter}>
        {children}
      </div>
      {shown && shown.count === 0 ? (
        <p className="au-sub au-rise">
          Nothing in “{shown.label}”. Switch back to All to see every line.
        </p>
      ) : null}
    </div>
  );
}
