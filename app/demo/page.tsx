import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { demoMode } from "@/security/roles";
import { ClosingBand, SiteFooter, SiteHeader, SiteHero } from "../site-chrome";
import { ArchitectureSection, MetricsSection, SafetySection } from "../site-sections";
import { DemoWorkspace } from "./demo-workspace";
import { loadWorkspaceProps } from "./load-workspace";
import "../home.css";
import "./demo.css";
import "../motion.css";
import "./workspace.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "MediSync Live Demo — Cross-EHR Transfer & Cited Clinical Sidebar",
  description:
    "Interactive Epic to Oracle Health (Cerner) FHIR R4 record transfer, page-level identity gating, deterministic safety panel, and cited clinical AI sidebar. Synthetic data only.",
};

export default async function DemoPage() {
  if (!demoMode()) notFound();
  const props = await loadWorkspaceProps();

  return (
    <div className="home-root ws-root">
      <SiteHeader ctaHref="#transfer" />
      <main className="home">
        <SiteHero
          id="demo-h1"
          title="Run a verified transfer from Epic to Cerner."
          lede="Move a synthetic FHIR R4 chart between EHRs, watch the identity gate quarantine a mismatched referral page, and ask the cited clinical sidebar about the result."
          primary={{ href: "#transfer", label: "Start a Transfer" }}
          secondary={{ href: "/sidebar", label: "Launch EHR Sidebar" }}
        >
          <DemoWorkspace {...props} />
        </SiteHero>
        <SafetySection />
        <ArchitectureSection />
        <MetricsSection />
        <ClosingBand
          demo
          primary={{ href: "#transfer", label: "Run Another Transfer" }}
          secondary={{ href: "/sidebar", label: "Launch EHR Sidebar" }}
        />
      </main>
      <SiteFooter demo />
    </div>
  );
}
