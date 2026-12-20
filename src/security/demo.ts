// Limits that apply only while DEMO_MODE is on, so a public deployment cannot reach a real EHR.
import { isLoopbackHost } from "@/security/net";
import { demoMode } from "@/security/roles";

/** True when this URL is an outside host and demo mode must refuse it. */
export function demoBlocksOutsideHost(
  raw: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!demoMode(env)) return false;
  try {
    return !isLoopbackHost(new URL(raw).hostname);
  } catch {
    return true;
  }
}
