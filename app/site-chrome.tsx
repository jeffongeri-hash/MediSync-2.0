import Link from "next/link";
import type { ReactNode } from "react";
import { enterDemo } from "./demo/actions";
import { HomeThemeToggle } from "./home-theme-toggle";

export function BrandMark() {
  return (
    <svg className="home-brand-mark" viewBox="0 0 28 28" aria-hidden="true">
      <rect className="home-brand-mark-bg" width="28" height="28" rx="8" />
      <rect x="6" y="8" width="10" height="4.5" rx="2.25" fill="#93C5FD" />
      <rect x="12" y="15.5" width="10" height="4.5" rx="2.25" fill="#FFFFFF" />
      <circle cx="19.75" cy="10.25" r="2.25" fill="#FFFFFF" />
      <circle cx="8.25" cy="17.75" r="2.25" fill="#60A5FA" />
    </svg>
  );
}

const NAV = [
  { id: "product", label: "Product" },
  { id: "transfer", label: "Transfer" },
  { id: "safety", label: "Safety" },
  { id: "architecture", label: "FHIR & Models" },
];

/** Shared top bar for every MediSync site page. Each page provides the four section anchors. */
export function SiteHeader({ ctaHref }: { ctaHref: string }) {
  return (
    <header className="home-topbar">
      <div className="home-topbar-inner">
        <Link href="/" className="home-wordmark">
          <BrandMark />
          <span>MediSync</span>
        </Link>

        <nav className="home-nav" aria-label="Homepage sections">
          {NAV.map((item) => (
            <a key={item.id} href={`#${item.id}`}>
              {item.label}
            </a>
          ))}
        </nav>

        <div className="home-topbar-actions">
          <HomeThemeToggle />
          <Link className="home-topbar-cta" href={ctaHref}>
            Live Demo
          </Link>
        </div>
      </div>
    </header>
  );
}

export function SiteFooter({ demo }: { demo: boolean }) {
  return (
    <footer className="home-footer">
      <div className="home-footer-inner">
        <div className="home-footer-brand">
          <Link href="/" className="home-wordmark">
            <BrandMark />
            <span>MediSync</span>
          </Link>
          <p className="home-footer-note">
            Synthetic data only (Synthea). No real patient information is used anywhere.
          </p>
        </div>

        <nav className="home-footer-nav" aria-label="Sandbox routes">
          {demo ? <Link href="/demo">Open the intake and transfer demo</Link> : null}
          <Link href="/intake">Upload</Link>
          <Link href="/review">Review</Link>
          {demo ? <Link href="/sidebar">EHR Sidebar</Link> : null}
          {demo ? <Link href="/reconcile">Reconcile</Link> : null}
          <Link href="/smart">SMART Launch</Link>
        </nav>
      </div>
    </footer>
  );
}

export function SiteHero({
  id,
  title,
  lede,
  primary,
  secondary,
  children,
}: {
  id: string;
  title: string;
  lede: string;
  primary: { href: string; label: string };
  secondary: { href: string; label: string };
  children: ReactNode;
}) {
  return (
    <section id="product" className="home-hero" aria-labelledby={id}>
      <div className="home-hero-copy">
        <h1 id={id} className="home-h1">
          {title}
        </h1>
        <p className="home-lede">{lede}</p>
        <div className="home-hero-actions">
          <Link className="home-cta-primary" href={primary.href}>
            {primary.label} <span aria-hidden="true">→</span>
          </Link>
          <Link className="home-cta-secondary" href={secondary.href}>
            {secondary.label}
          </Link>
        </div>
      </div>
      {children}
    </section>
  );
}

export function SiteSection({
  id,
  title,
  lede,
  children,
}: {
  id: string;
  title: string;
  lede: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="home-section" aria-labelledby={`${id}-h`}>
      <div className="home-section-head">
        <h2 id={`${id}-h`} className="home-h2">
          {title}
        </h2>
        <p className="home-section-lede">{lede}</p>
      </div>
      {children}
    </section>
  );
}

export function ClosingBand({
  demo,
  primary,
  secondary,
}: {
  demo: boolean;
  primary: { href: string; label: string };
  secondary: { href: string; label: string };
}) {
  return (
    <section id="sandbox" className="home-closing-section" aria-labelledby="closing-h">
      <div className="home-closing-band">
        <h2 id="closing-h" className="home-closing-title">
          Test the clinical workspace on synthetic records.
        </h2>
        <p className="home-closing-lede">
          Run an Epic-to-Cerner transfer, trigger the identity gate, and inspect cited sidebar
          answers on Synthea synthetic patients.
        </p>
        <div className="home-closing-actions">
          <Link className="home-cta-primary" href={primary.href}>
            {primary.label} <span aria-hidden="true">→</span>
          </Link>
          <Link className="home-cta-secondary" href={secondary.href}>
            {secondary.label}
          </Link>
        </div>

        {demo ? (
          <form action={enterDemo} className="home-role-row">
            <span className="home-role-label">Sandbox roles:</span>
            <button className="home-role-btn" name="role" value="provider" type="submit">
              Sign in as demo provider
            </button>
            <button className="home-role-btn" name="role" value="viewer" type="submit">
              Sign in as demo viewer
            </button>
          </form>
        ) : null}
      </div>
    </section>
  );
}
