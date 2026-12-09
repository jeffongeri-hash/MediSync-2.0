// Sends accepted reconcile lines to the launching EHR. A missing token, a refused write, or a server that does
// not declare the interaction leaves the line in the export package instead.
import type { CapabilitySummary } from "@/smart/capability";
import { onServer } from "@/smart/fetch";
import { safeFetch, type ResolveFn } from "@/security/net";
import { buildWritePackage, type WriteItem } from "@/smart/writeback";

type Entry = { request: { method: "POST" | "PUT"; url: string }; resource: Record<string, unknown> };

export async function postAcceptedWrites(input: {
  iss: string;
  token: string | null;
  entries: Entry[];
  fetchFn?: typeof fetch;
  resolve?: ResolveFn;
  /** Called once after a 401, to exchange a refresh token. */
  refresh?: () => Promise<string | null>;
}): Promise<{ sent: number; queued: number }> {
  if (!input.token || input.entries.length === 0) return { sent: 0, queued: input.entries.length };
  const host = new URL(input.iss).hostname;
  let token = input.token;
  let refreshed = false;
  let sent = 0;
  let queued = 0;
  for (const e of input.entries) {
    const url = new URL(e.request.url, input.iss.endsWith("/") ? input.iss : `${input.iss}/`).href;
    if (!onServer(url, input.iss)) {
      queued++;
      continue;
    }
    try {
      const res = await safeFetch(url, {
        method: e.request.method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/fhir+json",
          accept: "application/fhir+json",
        },
        body: JSON.stringify(e.resource),
        allowHosts: [host],
        fetchFn: input.fetchFn,
        resolve: input.resolve,
      });
      if (res.status === 401 && !refreshed && input.refresh) {
        refreshed = true;
        const next = await input.refresh();
        if (next) {
          token = next;
          const again = await safeFetch(url, {
            method: e.request.method,
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/fhir+json",
              accept: "application/fhir+json",
            },
            body: JSON.stringify(e.resource),
            allowHosts: [host],
            fetchFn: input.fetchFn,
            resolve: input.resolve,
          });
          if (again.ok) {
            sent++;
            continue;
          }
        }
      }
      if (res.ok) sent++;
      else queued++;
    } catch {
      queued++;
    }
  }
  return { sent, queued };
}

export function writesFor(input: {
  runId: string;
  items: WriteItem[];
  capability: CapabilitySummary | null;
  fhirPatientId: string;
  now: Date;
}): Entry[] {
  return buildWritePackage(input).bundle.entry;
}
