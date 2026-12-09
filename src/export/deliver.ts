// Delivery of an approved transfer to a receiving EHR (Phase 7): the configured targets and one FHIR transaction POST.
// Loopback targets stay on for the mock EHR. A remote target is off until TRANSFER_<NAME>_REMOTE=1, and then only
// over HTTPS after the SSRF checks in src/security/net.ts. Errors name variables and codes, never values or the
// target's diagnostics (which may echo record content).
import { z } from "zod";
import { clientCredentialsToken, type TargetAuth } from "@/export/oauth";
import { isOutputProfile, type OutputProfile } from "@/export/profiles";
import { demoBlocksOutsideHost } from "@/security/demo";
import { demoMode } from "@/security/roles";
import { checkUrl, isLoopbackHost, NetError, safeFetch, type ResolveFn } from "@/security/net";

/** A receiving EHR: TRANSFER_TARGETS name, a label for the UI, and its FHIR base URL (no trailing slash). */
export type TransferTarget = {
  name: string;
  label: string;
  url: string;
  profile: OutputProfile;
  /** TRANSFER_<NAME>_REMOTE=1. Loopback targets are never remote. */
  remote?: boolean;
  auth?: TargetAuth | null;
};

export class TransferTargetError extends Error {}

const TARGET_NAME = /^[a-z][a-z0-9-]{0,19}$/;

/** TRANSFER_<NAME>_<FIELD> for a target name ("ehr-b" -> TRANSFER_EHR_B_URL). */
export const targetVar = (
  name: string,
  field: "URL" | "LABEL" | "PROFILE" | "REMOTE" | "TOKEN_URL" | "CLIENT_ID" | "CLIENT_SECRET" | "PRIVATE_KEY" | "SCOPES",
) => `TRANSFER_${name.toUpperCase().replace(/-/g, "_")}_${field}`;

const on = (v: string | undefined) => v === "1" || v?.toLowerCase() === "true";

function readAuth(env: Record<string, string | undefined>, name: string): TargetAuth | null {
  const tokenUrl = env[targetVar(name, "TOKEN_URL")]?.trim();
  const clientId = env[targetVar(name, "CLIENT_ID")]?.trim();
  const clientSecret = env[targetVar(name, "CLIENT_SECRET")]?.trim();
  const privateKey = env[targetVar(name, "PRIVATE_KEY")]?.trim().replace(/\\n/g, "\n");
  const scopes = env[targetVar(name, "SCOPES")]?.trim();
  if (!tokenUrl && !clientId && !clientSecret && !privateKey) return null;
  if (!tokenUrl || !clientId || (!clientSecret && !privateKey))
    throw new TransferTargetError(
      `${name} auth needs ${targetVar(name, "TOKEN_URL")}, ${targetVar(name, "CLIENT_ID")}, and ${targetVar(name, "CLIENT_SECRET")} or ${targetVar(name, "PRIVATE_KEY")}`,
    );
  try {
    checkUrl(tokenUrl, [new URL(tokenUrl).hostname]);
  } catch (err) {
    throw new TransferTargetError(
      `${targetVar(name, "TOKEN_URL")} ${err instanceof NetError ? err.message : "is not a usable URL"}`,
    );
  }
  return { tokenUrl, clientId, ...(clientSecret ? { clientSecret } : {}), ...(privateKey ? { privateKey } : {}), ...(scopes ? { scopes } : {}) };
}

/** TRANSFER_TARGETS=ehrb with TRANSFER_EHRB_URL (a FHIR base) and optional TRANSFER_EHRB_LABEL. Unset: none. */
export function transferTargets(
  env: Record<string, string | undefined> = process.env,
): TransferTarget[] {
  const names = (env.TRANSFER_TARGETS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return names.map((name) => {
    if (!TARGET_NAME.test(name))
      throw new TransferTargetError("TRANSFER_TARGETS holds an invalid name (a-z, 0-9, -)");
    const v = targetVar(name, "URL");
    const raw = (env[v] ?? "").trim().replace(/\/+$/, "");
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new TransferTargetError(`set ${v} to the target's FHIR base URL (see .env.example)`);
    }
    const remote = on(env[targetVar(name, "REMOTE")]);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (!isLoopbackHost(host)) {
      if (!remote)
        throw new TransferTargetError(
          `${v} is not a loopback test server; set ${targetVar(name, "REMOTE")}=1 to allow this host (docs/DECISIONS.md)`,
        );
      try {
        checkUrl(raw, [host]);
      } catch (err) {
        throw new TransferTargetError(`${v} ${err instanceof NetError ? err.message : "is not a usable URL"}`);
      }
    } else if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new TransferTargetError(`${v} must be an http(s) URL`);
    }
    if (url.username || url.password) throw new TransferTargetError(`${v} must not include credentials`);
    const profileRaw = env[targetVar(name, "PROFILE")]?.trim() || "us-core";
    if (!isOutputProfile(profileRaw))
      throw new TransferTargetError(
        `${targetVar(name, "PROFILE")} must be us-core, epic, or oracle`,
      );
    return {
      name,
      label: env[targetVar(name, "LABEL")]?.trim() || name,
      url: raw,
      profile: profileRaw,
      remote: remote && !isLoopbackHost(host),
      auth: readAuth(env, name),
    };
  });
}

/** Hosts a remote bulk pull may use: every TRANSFER_* target with REMOTE=1. */
export function remoteAllowHosts(env: Record<string, string | undefined> = process.env): string[] {
  if (demoMode(env)) return [];
  return transferTargets(env).flatMap((t) => {
    if (!t.remote) return [];
    const hosts = [new URL(t.url).hostname];
    if (t.auth) hosts.push(new URL(t.auth.tokenUrl).hostname);
    return hosts;
  });
}

/** What the target answered. Ids and counts only. */
export type Delivery = {
  httpStatus: number | null;
  /** Resources the target created, per type, from the response locations. */
  created: Record<string, number>;
  /** The id the target assigned to the Patient. */
  targetPatientId: string | null;
  error: string | null;
};

const responseSchema = z.looseObject({
  resourceType: z.literal("Bundle"),
  type: z.literal("transaction-response"),
  entry: z.array(
    z.looseObject({
      response: z.looseObject({ status: z.string(), location: z.string().optional() }),
    }),
  ),
});
const outcomeCodes = z.looseObject({
  resourceType: z.literal("OperationOutcome"),
  issue: z.array(z.looseObject({ code: z.string() })),
});
const LOCATION = /^(?:.*\/)?([A-Z][A-Za-z]+)\/([A-Za-z0-9\-.]{1,64})(?:\/_history\/[^/]+)?$/;

/**
 * POSTs a transaction Bundle to the target's base and checks the answer: a transaction-response with one created
 * entry per entry sent. A failure comes back in `error`, not as a throw.
 */
function allowHostsOf(target: TransferTarget): string[] {
  const hosts = [new URL(target.url).hostname];
  if (target.auth) hosts.push(new URL(target.auth.tokenUrl).hostname);
  return hosts;
}

export async function postTransaction(
  target: TransferTarget,
  bundleText: string,
  {
    fetchFn = fetch,
    timeoutMs = 30_000,
    resolve,
    env = process.env,
  }: { fetchFn?: typeof fetch; timeoutMs?: number; resolve?: ResolveFn; env?: Record<string, string | undefined> } = {},
): Promise<Delivery> {
  const sent = (JSON.parse(bundleText) as { entry: unknown[] }).entry.length;
  const out: Delivery = { httpStatus: null, created: {}, targetPatientId: null, error: null };
  if (demoBlocksOutsideHost(target.url, env)) {
    out.error = "demo mode does not send to outside hosts";
    return out;
  }
  const allowHosts = allowHostsOf(target);
  let res: Response;
  try {
    const headers: Record<string, string> = {
      "content-type": "application/fhir+json",
      accept: "application/fhir+json",
    };
    if (target.auth) {
      headers.authorization = `Bearer ${await clientCredentialsToken(target.auth, { allowHosts, fetchFn, resolve })}`;
    }
    res = await safeFetch(target.url, {
      method: "POST",
      headers,
      body: bundleText,
      allowHosts,
      timeoutMs,
      fetchFn,
      resolve,
    });
  } catch (err) {
    const name = err instanceof NetError ? err.message : err instanceof Error ? err.name : "Error";
    out.error = `could not reach ${target.name} (${name === "TimeoutError" ? "timed out" : name})`;
    return out;
  }
  out.httpStatus = res.status;
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const codes = outcomeCodes.safeParse(body);
    out.error = `${target.name} answered HTTP ${res.status}${
      codes.success ? ` (${codes.data.issue.map((i) => i.code).join(", ")})` : ""
    }`;
    return out;
  }
  const parsed = responseSchema.safeParse(body);
  if (!parsed.success) {
    out.error = `${target.name} did not answer with a transaction-response Bundle`;
    return out;
  }
  if (parsed.data.entry.length !== sent) {
    out.error = `${target.name} answered ${parsed.data.entry.length} entries for ${sent} sent`;
    return out;
  }
  for (const e of parsed.data.entry) {
    const m = LOCATION.exec(e.response.location ?? "");
    if (!/^20[01]\b/.test(e.response.status) || !m) {
      out.error = `${target.name} did not create every entry (status ${e.response.status.slice(0, 40)})`;
      return out;
    }
    out.created[m[1]!] = (out.created[m[1]!] ?? 0) + 1;
    if (m[1] === "Patient") out.targetPatientId = m[2]!;
  }
  return out;
}
