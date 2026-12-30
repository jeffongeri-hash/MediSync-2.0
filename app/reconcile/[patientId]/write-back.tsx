// Dry-run write-back for a launched patient: what the accepted and edited lines would write to the EHR, and by which
// path, given the CapabilityStatement read at launch. Nothing is sent.
import { getDb } from "@/db";
import type { CapabilitySummary } from "@/smart/capability";
import type { SmartSession } from "@/smart/session";
import { buildWritePackage, loadWriteItems } from "@/smart/writeback";
import { commitAccepted } from "../actions";
import { Group } from "../../app-shell";
import { StatusPill } from "../../site-icons";
import { CommitButton } from "./commit-button";

export async function WriteBack({
  session,
  runId,
  patientId,
}: {
  session: SmartSession;
  runId: string;
  patientId: string;
}) {
  const capability =
    ((session.fetchSummary ?? {}) as { capability?: CapabilitySummary | null }).capability ?? null;
  const pkg = buildWritePackage({
    runId,
    items: await loadWriteItems(getDb(), runId),
    capability,
    fhirPatientId: session.fhirPatientId ?? "",
    now: new Date(),
  });
  const viaFhir = pkg.candidates.filter((c) => c.path === "fhir").length;
  return (
    <Group
      id="writeback-h"
      title="Write-back"
      className="au-writeback"
      lede={
        pkg.candidates.length === 0
          ? "No accepted or edited line would change the chart yet."
          : `${pkg.candidates.length} line(s) would change the chart: ${viaFhir} by a FHIR write the server declares, ${
              pkg.candidates.length - viaFhir
            } only through the export package.`
      }
    >
      {pkg.candidates.length > 0 ? (
        <ul className="au-list">
          {pkg.candidates.map((c, i) => (
            <li key={c.itemId} className="au-row au-rise" data-i={Math.min(i, 8)}>
              <div className="au-row-body">
                <p className="au-row-title">{c.display}</p>
                <p className="au-code">
                  {c.interaction} {c.resourceType}
                </p>
                <p className="au-sub">{c.reason}</p>
              </div>
              <span className="au-stat">{c.decision}</span>
              <StatusPill tone={c.path === "fhir" ? "verified" : "neutral"}>
                {c.path === "fhir" ? "FHIR write" : "Export package only"}
              </StatusPill>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="au-actions">
        <form action={commitAccepted}>
          <input type="hidden" name="patientId" value={patientId} />
          <input type="hidden" name="runId" value={runId} />
          <CommitButton />
        </form>
        <a className="au-btn" data-variant="quiet" href={`/smart/writeback/${runId}`}>
          Download the package (JSON)
        </a>
      </div>
    </Group>
  );
}
