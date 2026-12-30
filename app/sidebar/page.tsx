import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { demoMode } from "@/security/roles";
import { ClosingBand, SiteFooter, SiteHeader, SiteHero } from "../site-chrome";
import { ArchitectureSection, MetricsSection, SafetySection } from "../site-sections";
import { DemoWorkspace } from "../demo/demo-workspace";
import { loadWorkspaceProps } from "../demo/load-workspace";
import "../home.css";
import "../demo/demo.css";
import "../motion.css";
import "../demo/workspace.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "MediSync EHR Sidebar — Deterministic Safety & Cited Answers",
  description:
    "The MediSync EHR clinical sidebar: a pinned deterministic safety panel above cited answers over FHIR R4. Synthetic data only.",
};

export default async function SidebarPage() {
  if (!demoMode()) notFound();
  const props = await loadWorkspaceProps();

  return (
    <div className="home-root ws-root">
      <SiteHeader ctaHref="/demo" />
      <main className="home">
        <SiteHero
          id="sidebar-h1"
          title="The EHR sidebar that cites every answer."
          lede="Code status, allergies, and medication conflicts are pinned from source records. Every other answer links back to the exact FHIR R4 resource behind it."
          primary={{ href: "#workspace", label: "Open the Sidebar" }}
          secondary={{ href: "/demo", label: "See Epic ↔ Cerner Transfer" }}
        >
          <DemoWorkspace {...props} mode="sidebar" />
        </SiteHero>
        <SafetySection />
        <ArchitectureSection />
        <MetricsSection />
        <ClosingBand
          demo
          primary={{ href: "/demo", label: "Open Live Demo" }}
          secondary={{ href: "#workspace", label: "Back to the Sidebar" }}
        />
      </main>
      <SiteFooter demo />
    </div>
  );
}
