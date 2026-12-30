import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { demoMode } from "@/security/roles";
import { resolveClinicalAiProvider } from "@/lib/clinical-ai";
import { loadDemoClinicalContexts } from "@/lib/clinical-chart";
import { loadSafetyPanelSeeds } from "@/lib/safety-panel/load";
import { buildAllSpecialtySnapshots } from "@/lib/clinical-snapshot";
import { ClinicalWorkspace, type ComplaintView } from "../../demo/clinical-workspace";
import { HomeThemeSync } from "../../home-theme-toggle";
import "../../home.css";
import "../../motion.css";
import "./embed.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "MediSync · EHR panel" };

const VIEWS: readonly ComplaintView[] = ["transfer", "chest-pain", "elderly-fall", "obgyn", "pediatrics"];

// MediSync panel embedded inside a local EHR chart (OpenEMR / OpenMRS) through a same-origin
// reverse proxy on the EHR host. Synthetic data only.
export default async function EhrEmbedPage({
  searchParams,
}: {
  searchParams: Promise<{ ehr?: string; patient?: string; view?: string; panel?: string }>;
}) {
  if (!demoMode()) notFound();
  const q = await searchParams;
  const ehr = q.ehr === "openmrs" ? "OpenMRS 3" : "OpenEMR 7";
  const panel = q.panel === "snapshot" ? "snapshot" : q.panel === "workspace" ? "workspace" : "sidebar";
  const view: ComplaintView = VIEWS.includes(q.view as ComplaintView)
    ? (q.view as ComplaintView)
    : "transfer";
  const patient = (q.patient ?? "").slice(0, 80) || undefined;
  const [contexts, safetyPanels] = await Promise.all([
    loadDemoClinicalContexts(getDb(), ehr),
    loadSafetyPanelSeeds(getDb()),
  ]);
  const specialtySnapshots = buildAllSpecialtySnapshots();

  return (
    <main className={`home-root ehr-embed ehr-embed-${panel}`} data-ehr={ehr}>
      <HomeThemeSync />
      <div className="ehr-embed-banner">
        <strong>MediSync</strong> inside {ehr} · Synthetic data only
      </div>
      <ClinicalWorkspace
        patients={contexts}
        initialProviderLabel={resolveClinicalAiProvider().label}
        specialtySnapshots={specialtySnapshots}
        initialPatientName={patient}
        initialView={view}
        safetyPanels={safetyPanels}
      />
    </main>
  );
}
