import Link from "next/link";
import { enterDemo } from "./demo/actions";
import { FlowArrow } from "./brand";
import { demoMode } from "@/security/roles";

// Reads DEMO_MODE per request, not at build time.
export const dynamic = "force-dynamic";

export default function Home() {
  const demo = demoMode();
  return (
    <main className="page">
      <header className="masthead">
        <div className="masthead-row">
          <p className="eyebrow">Cross-EHR transfer</p>
          {demo ? <span className="pill pill-synthetic">Synthetic data · Synthea</span> : null}
        </div>
        <h1>Move a patient&apos;s record between EHRs, then reconcile what arrives.</h1>
        <p className="lede">
          A SMART on FHIR app for Epic. It ingests outside records, maps them to FHIR R4, and puts
          every incoming medication, problem and allergy in front of a provider before anything
          touches the chart.
        </p>
      </header>

      <section className="flow" aria-label="How a record moves">
        <article className="flow-card">
          <p className="eyebrow">Source EHR</p>
          <p className="flow-title">Outside record</p>
          <p className="fine">Chart read over FHIR R4 or a C-CDA document, stored as received.</p>
          <ul className="chips">
            <li className="chip">Problems</li>
            <li className="chip">Medications</li>
            <li className="chip">Allergies</li>
            <li className="chip">Labs</li>
          </ul>
        </article>
        <FlowArrow />
        <article className="flow-card flow-card-accent">
          <p className="eyebrow">Translation layer</p>
          <p className="flow-title">MediSync</p>
          <ul className="flow-list">
            <li>Map codes and fields</li>
            <li>Normalize units and terms</li>
            <li>Reconcile with a clinician</li>
          </ul>
        </article>
        <FlowArrow />
        <article className="flow-card">
          <p className="eyebrow">Destination EHR</p>
          <p className="flow-title">Approved items only</p>
          <p className="fine">
            A clinician approves the bundle before it is sent. Every action is logged.
          </p>
          <ul className="chips">
            <li className="chip">Problems</li>
            <li className="chip">Medications</li>
            <li className="chip">Allergies</li>
            <li className="chip">Labs</li>
          </ul>
        </article>
      </section>

      {demo ? (
        <>
          <form action={enterDemo} className="home-actions">
            <button className="button" name="role" value="provider" type="submit">
              Sign in as demo provider
            </button>
            <button className="button-quiet" name="role" value="viewer" type="submit">
              Sign in as demo viewer
            </button>
          </form>
          <p className="home-actions">
            <Link className="button" href="/demo">
              Open the intake and transfer demo
            </Link>
            <Link className="button-quiet" href="/intake">
              Upload an outside record
            </Link>
            <Link className="button-quiet" href="/review">
              Review queue
            </Link>
            <Link className="button-quiet" href="/reconcile">
              Reconcile outside records
            </Link>
          </p>
        </>
      ) : (
        <p>
          Open MediSync from a patient&apos;s chart in your EHR. The launch signs you in and opens
          that patient.
        </p>
      )}
      <p className="fine">
        Synthetic data only (Synthea). No real patient information is used anywhere.
      </p>
    </main>
  );
}
