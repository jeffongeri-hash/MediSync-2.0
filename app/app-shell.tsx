import Link from "next/link";
import type { ReactNode } from "react";
import { demoMode } from "@/security/roles";
import { AppIcon, CheckMark, type AppIconName } from "./app-icons";
import { Counter } from "./app-motion";
import { HomeThemeToggle } from "./home-theme-toggle";
import { BrandMark, SiteFooter } from "./site-chrome";
import { StatusPill, type StatusTone } from "./site-icons";
import "./home.css";
import "./motion.css";
import "./app-ui.css";

export type AppRoute = "intake" | "reconcile" | "review" | "smart";

export type RailItem = { href: string; label: string; count?: number; tone?: StatusTone };

const ROUTES: {
  id: AppRoute;
  href: string;
  label: string;
  icon: AppIconName;
  demoOnly?: boolean;
}[] = [
  { id: "intake", href: "/intake", label: "Upload", icon: "upload" },
  { id: "reconcile", href: "/reconcile", label: "Reconcile", icon: "reconcile", demoOnly: true },
  { id: "review", href: "/review", label: "Review", icon: "review" },
  { id: "smart", href: "/smart", label: "SMART launch", icon: "launch" },
];

/** Working-screen frame: landing-page chrome around a quiet left rail and the page body. */
export function AppShell({
  route,
  rail,
  railFoot,
  children,
}: {
  route: AppRoute;
  rail?: { title: string; items: RailItem[] };
  railFoot?: ReactNode;
  children: ReactNode;
}) {
  const demo = demoMode();
  const routes = ROUTES.filter((r) => demo || !r.demoOnly);
  return (
    <div className="home-root au-root">
      <header className="home-topbar au-topbar">
        <div className="home-topbar-inner">
          <Link href="/" className="home-wordmark">
            <BrandMark />
            <span>MediSync</span>
          </Link>
          <nav className="home-nav" aria-label="Site">
            <Link href="/">Overview</Link>
            {demo ? <Link href="/demo">Transfer demo</Link> : null}
            {demo ? <Link href="/sidebar">EHR sidebar</Link> : null}
          </nav>
          <div className="home-topbar-actions">
            <HomeThemeToggle />
          </div>
        </div>
      </header>
      <div className="au-frame">
        <div className="au-shell">
          <aside className="au-rail" aria-label="Workspace navigation">
            <nav className="au-nav" aria-label="Workspace">
              <p className="au-rail-title">Workspace</p>
              <ul>
                {routes.map((r) => (
                  <li key={r.id}>
                    <Link
                      href={r.href}
                      className="au-nav-link"
                      aria-current={r.id === route ? "page" : undefined}
                    >
                      <AppIcon name={r.icon} size="sm" />
                      <span>{r.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
            {rail && rail.items.length > 0 ? (
              <nav className="au-nav au-nav-sub" aria-label={rail.title}>
                <p className="au-rail-title">{rail.title}</p>
                <ul>
                  {rail.items.map((item) => (
                    <li key={item.href}>
                      <a href={item.href} className="au-nav-link">
                        <span
                          className="au-dot"
                          data-tone={item.tone ?? "neutral"}
                          aria-hidden="true"
                        />
                        <span>{item.label}</span>
                        {item.count !== undefined ? (
                          <span className="au-count">{item.count}</span>
                        ) : null}
                      </a>
                    </li>
                  ))}
                </ul>
              </nav>
            ) : null}
            {railFoot ? <div className="au-rail-foot">{railFoot}</div> : null}
          </aside>
          <main className="au-main">{children}</main>
        </div>
      </div>
      <SiteFooter demo={demo} />
    </div>
  );
}

export function PageHead({
  title,
  lede,
  back,
  meta,
  actions,
}: {
  title: ReactNode;
  lede?: ReactNode;
  back?: { href: string; label: string };
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="au-head">
      <div className="au-head-copy">
        {back ? (
          <Link className="au-back" href={back.href}>
            <span aria-hidden="true">←</span> {back.label}
          </Link>
        ) : null}
        <h1 className="au-h1">{title}</h1>
        {lede ? <p className="au-lede">{lede}</p> : null}
        {meta ? <div className="au-meta">{meta}</div> : null}
      </div>
      {actions ? <div className="au-head-actions">{actions}</div> : null}
    </div>
  );
}

export function Group({
  id,
  title,
  lede,
  aside,
  children,
  className,
}: {
  id: string;
  title: ReactNode;
  lede?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={className ? `au-group ${className}` : "au-group"} aria-labelledby={id}>
      <div className="au-group-head">
        <div>
          <h2 id={id} className="au-h2">
            {title}
          </h2>
          {lede ? <p className="au-sub">{lede}</p> : null}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Notice({
  children,
  tone = "error",
}: {
  children: ReactNode;
  tone?: "error" | "ok" | "info";
}) {
  return (
    <p
      className={tone === "ok" ? "sent au-notice" : "notice au-notice"}
      data-tone={tone}
      role={tone === "error" ? "alert" : "status"}
    >
      {children}
    </p>
  );
}

export function Empty({
  icon = "empty",
  title,
  children,
  action,
}: {
  icon?: AppIconName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="au-empty">
      <span className="au-empty-art">
        <AppIcon name={icon} size="lg" />
      </span>
      <p className="au-empty-title">{title}</p>
      {children ? <p className="au-sub">{children}</p> : null}
      {action}
    </div>
  );
}

export type KpiTile = {
  label: string;
  value: number;
  unit?: string;
  note?: string;
  tone?: StatusTone;
  bars?: number[];
};

export function Kpis({ items, label }: { items: KpiTile[]; label: string }) {
  return (
    <ul className="au-kpis" aria-label={label}>
      {items.map((k, i) => (
        <li key={k.label} className="au-kpi au-rise" data-i={i}>
          <span className="au-label">{k.label}</span>
          <span className="au-kpi-row">
            <span className="au-kpi-value">
              <Counter value={k.value.toLocaleString("en-US")} />
              {k.unit ? <span className="au-kpi-unit">{k.unit}</span> : null}
            </span>
            {k.bars && k.bars.length > 2 ? <Bars values={k.bars} /> : null}
          </span>
          {k.note ? (
            <span className="au-kpi-note">
              <span className="au-dot" data-tone={k.tone ?? "neutral"} aria-hidden="true" />
              {k.note}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function Bars({ values }: { values: number[] }) {
  const shown = values.slice(-10);
  const max = Math.max(1, ...shown);
  const w = shown.length * 6;
  return (
    <svg className="au-bars" viewBox={`0 0 ${w} 28`} width={w} height={28} aria-hidden="true">
      {shown.map((v, i) => {
        const h = Math.max(3, Math.round((v / max) * 28));
        return (
          <rect
            key={i}
            x={i * 6}
            y={28 - h}
            width="4"
            height={h}
            rx="2"
            data-lead={i === shown.length - 1 ? "true" : "false"}
            data-i={i}
          />
        );
      })}
    </svg>
  );
}

export type Segment = {
  label: string;
  value: number;
  tone: "accent" | "ink" | "mid" | "soft" | "good" | "warn" | "bad";
};

/** Proportional stacked bar. SVG geometry keeps it free of inline styles. */
export function SegmentBar({ segments, label }: { segments: Segment[]; label: string }) {
  const total = segments.reduce((a, s) => a + s.value, 0);
  const live = segments.filter((s) => s.value > 0);
  const gap = live.length > 1 ? 0.6 : 0;
  const usable = 100 - gap * Math.max(0, live.length - 1);
  return (
    <div className="au-segbar">
      <svg
        className="au-segbar-track"
        viewBox="0 0 100 8"
        preserveAspectRatio="none"
        role="img"
        aria-label={label}
      >
        <rect className="au-seg-track" x="0" y="0" width="100" height="8" />
        {live.map((s, i) => {
          const w = (s.value / total) * usable;
          const before = live.slice(0, i).reduce((a, p) => a + p.value, 0);
          const at = (before / total) * usable + gap * i;
          return (
            <rect
              key={s.label}
              className="au-seg"
              data-tone={s.tone}
              data-i={i}
              x={at}
              y="0"
              width={w}
              height="8"
            />
          );
        })}
      </svg>
      <ul className="au-legend">
        {segments.map((s) => (
          <li key={s.label}>
            <span className="au-swatch" data-tone={s.tone} aria-hidden="true" />
            {s.label} <span className="au-num">{s.value.toLocaleString("en-US")}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <svg
      className="au-meter"
      viewBox="0 0 100 6"
      preserveAspectRatio="none"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.max(max, 1)}
      aria-valuenow={Math.min(value, Math.max(max, 1))}
    >
      <rect className="au-seg-track" x="0" y="0" width="100" height="6" />
      <rect className="au-meter-fill" x="0" y="0" width={pct} height="6" />
    </svg>
  );
}

export function Ring({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <span className="au-ring" role="img" aria-label={`${label}: ${pct}%`}>
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <circle className="au-ring-track" cx="32" cy="32" r="27" />
        {pct > 0 ? (
          <circle
            className="au-ring-fill"
            cx="32"
            cy="32"
            r="27"
            pathLength={100}
            strokeDasharray={`${pct} 100`}
            transform="rotate(-90 32 32)"
          />
        ) : null}
      </svg>
      <span className="au-ring-value" aria-hidden="true">
        {pct}%
      </span>
    </span>
  );
}

export type Step = { label: string; detail?: string; state: "done" | "active" | "todo" | "warn" };

export function Pipeline({ steps, label }: { steps: Step[]; label: string }) {
  return (
    <ol className="au-pipe" aria-label={label}>
      {steps.map((s, i) => (
        <li
          key={s.label}
          className="au-step"
          data-state={s.state}
          data-i={i}
          aria-current={s.state === "active" ? "step" : undefined}
        >
          <span className="au-step-mark" aria-hidden="true">
            {s.state === "done" ? <CheckMark /> : i + 1}
          </span>
          <span className="au-step-copy">
            <span className="au-step-label">{s.label}</span>
            {s.detail ? <span className="au-step-detail">{s.detail}</span> : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function severityTone(severity: string): StatusTone {
  const s = severity.toLowerCase();
  if (s === "error" || s === "high") return "blocked";
  if (s === "warning") return "caution";
  return "neutral";
}

export function Severity({ severity }: { severity: string }) {
  const text = severity.charAt(0).toUpperCase() + severity.slice(1).toLowerCase();
  return <StatusPill tone={severityTone(severity)}>{text}</StatusPill>;
}

export const plural = (n: number, one: string, many = one + "s") =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export const humanize = (code: string) => {
  const s = code.replaceAll("_", " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};
