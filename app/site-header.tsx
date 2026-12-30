import Link from "next/link";
import { demoMode } from "@/security/roles";
import { LogoMark } from "./brand";
import { SiteNav } from "./site-nav";

/** Shared chrome for every real view. Demo-only routes stay hidden when demo mode is off (they 404). */
export function SiteHeader() {
  const demo = demoMode();
  const links = [
    ...(demo
      ? [
          { href: "/demo", label: "Transfer" },
          { href: "/reconcile", label: "Reconcile" },
        ]
      : []),
    { href: "/intake", label: "Upload" },
    { href: "/review", label: "Review" },
    { href: "/smart", label: "SMART launch" },
  ];
  return (
    <header className="site-header">
      <div className="site-header-bar">
        <Link href="/" className="brand">
          <LogoMark />
          <span>MediSync</span>
        </Link>
        <SiteNav links={links} />
        {demo ? (
          <Link className="button header-cta" href="/demo#transfer">
            Run a transfer
          </Link>
        ) : (
          <Link className="button header-cta" href="/smart">
            Open launch
          </Link>
        )}
      </div>
    </header>
  );
}
