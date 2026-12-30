import Link from "next/link";
import { demoMode } from "@/security/roles";
import { HomePreview } from "./home-preview";
import { HomeTransferDemo } from "./home-transfer-demo";
import { LiquidBackground } from "./liquid-background";
import { ClosingBand, SiteFooter, SiteHeader } from "./site-chrome";
import { ArchitectureSection, MetricsSection, SafetySection } from "./site-sections";
import "./home.css";
import "./motion.css";
import "./liquid-background.css";

// Reads DEMO_MODE per request, not at build time.
export const dynamic = "force-dynamic";

export default function Home() {
  const demo = demoMode();
  const primaryHref = demo ? "/demo" : "/smart";

  return (
    <div className="home-root home-landing">
      <LiquidBackground />
      <SiteHeader ctaHref={primaryHref} />

      <main className="home">
        <section id="product" className="home-hero" aria-labelledby="home-h1">
          <div className="home-hero-copy">
            <h1 id="home-h1" className="home-h1">
              Outside records, verified before the chart opens.
            </h1>
            <p className="home-lede">
              MediSync transfers FHIR R4 charts between Epic and Oracle Health (Cerner), blocks
              mismatched referral pages, and pins deterministic safety above cited sidebar answers.
            </p>
            <div className="home-hero-actions">
              <Link className="home-cta-primary" href={primaryHref}>
                Open Live Demo <span aria-hidden="true">→</span>
              </Link>
              <a className="home-cta-secondary" href="#transfer">
                See Epic ↔ Cerner Transfer
              </a>
            </div>
          </div>

          <div className="home-stage">
            <HomePreview />
          </div>
        </section>

        <section id="transfer" className="home-section" aria-labelledby="transfer-h">
          <div className="home-section-head">
            <h2 id="transfer-h" className="home-h2">
              Move verified records cleanly between EHRs.
            </h2>
            <p className="home-section-lede">
              Transmit structured FHIR R4 bundles and scanned referral faxes between Epic Hyperspace
              and Oracle Health (Cerner) with page-level identity gating in the middle.
            </p>
          </div>

          <HomeTransferDemo />
        </section>

        <SafetySection />

        <ArchitectureSection />

        <MetricsSection />

        <ClosingBand
          demo={demo}
          primary={{ href: primaryHref, label: "Open Live Demo" }}
          secondary={{ href: demo ? "/sidebar" : "/smart", label: "Launch EHR Sidebar" }}
        />
      </main>

      <SiteFooter demo={demo} />
    </div>
  );
}
