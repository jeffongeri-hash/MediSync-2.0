import type { Metadata } from "next";
import { demoMode } from "@/security/roles";
import { SiteHeader } from "./site-header";
import "./globals.css";

// Rendered per request so every page carries the CSP nonce from proxy.ts (static pages would have none).
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "MediSync — Verified Clinical Record Reconciliation",
  description:
    "Cross-EHR record transfer, deterministic clinical safety, and cited sidebar answers over FHIR R4. Synthetic data only.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        {/* Plain Google Fonts link (not next/font) so the static demo snapshot can load the same faces. */}
        {/* eslint-disable-next-line @next/next/no-page-custom-font -- root layout applies to every page */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,400;0,9..40,500;0,9..40,600;0,9..40,700&family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600;700&family=Inter:wght@400;500;600;700&family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;1,6..72,400&family=Plus+Jakarta+Sans:wght@500;600;700&display=swap"
        />
      </head>
      <body>
        <a className="skip-link" href="#content">
          Skip to content
        </a>
        {demoMode() ? (
          <p className="demo-banner" role="status">
            <strong>Synthetic data only.</strong> This demo is not for real patient information
            (PHI). Nothing here is a medical record.
          </p>
        ) : null}
        <SiteHeader />
        <div id="content">{children}</div>
      </body>
    </html>
  );
}
