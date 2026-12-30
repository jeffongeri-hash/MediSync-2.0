// Launch context shown on every page reached through a SMART launch: which server, which user, which patient.
import { serverLabel } from "@/smart/config";
import type { RoleName } from "@/security/roles";
import type { SmartSession } from "@/smart/session";
import { formatDisplayName } from "@/lib/display-name";

const when = (d: Date) => d.toISOString().replace("T", " ").slice(0, 16) + " UTC";

export function LaunchBanner({
  session,
  name,
  role,
}: {
  session: SmartSession;
  name: string | null;
  role?: RoleName;
}) {
  return (
    <aside className="au-banner" aria-label="Launch context">
      <dl>
        <dt>Launched from</dt>
        <dd>
          {serverLabel(session.iss)} <span className="au-code">{session.iss}</span>
        </dd>
        <dt>Launch</dt>
        <dd>
          {session.launchType === "ehr" ? "EHR launch" : "Standalone launch"} ·{" "}
          {session.authorizedAt ? when(session.authorizedAt) : "not completed"}
        </dd>
        <dt>User</dt>
        <dd className="au-code">
          {session.fhirUser ??
            `not verified (id_token: ${(session.fetchSummary as { idToken?: string } | null)?.idToken ?? "none"}), so read-only`}
        </dd>
        {role ? (
          <>
            <dt>Role</dt>
            <dd>{role.toLowerCase()}</dd>
          </>
        ) : null}
        <dt>Patient</dt>
        <dd>
          {name ? formatDisplayName(name) : "unknown"} <span className="au-code">Patient/{session.fhirPatientId}</span>
          {session.encounterId ? (
            <span className="au-code"> · Encounter/{session.encounterId}</span>
          ) : null}
        </dd>
      </dl>
    </aside>
  );
}
