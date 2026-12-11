// SSRF guard for outbound FHIR. Loopback test servers stay allowed. Anything else must be HTTPS, on the
// caller's allowlist, and must resolve only to public addresses. Redirects are checked the same way.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export class NetError extends Error {}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export type ResolveFn = (host: string) => Promise<string[]>;

export const resolveHost: ResolveFn = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((r) => r.address);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.has(host.replace(/^\[|\]$/g, "").toLowerCase());
}

/** True for private, loopback, link-local, multicast, and other non-public addresses. */
export function isBlockedIp(ip: string): boolean {
  if (isIP(ip) === 4) return blockedV4(ip);
  if (isIP(ip) === 6) return blockedV6(ip.toLowerCase());
  return true;
}

function blockedV4(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function blockedV6(ip: string): boolean {
  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("::ffff:")) {
    const v4 = ip.slice("::ffff:".length);
    return isIP(v4) === 4 ? blockedV4(v4) : true;
  }
  const head = Number.parseInt(ip.split(":")[0] || "0", 16);
  if ((head & 0xfe00) === 0xfc00) return true;
  if ((head & 0xffc0) === 0xfe80) return true;
  if ((head & 0xff00) === 0xff00) return true;
  if (ip.startsWith("2001:db8")) return true;
  return false;
}

/** Drop hop-by-hop and encoding headers so a rebuilt body is not decoded a second time. */
function copyHeaders(headers: Headers): Headers {
  const out = new Headers(headers);
  out.delete("content-encoding");
  out.delete("content-length");
  out.delete("transfer-encoding");
  return out;
}

export async function assertResolved(host: string, resolve: ResolveFn = resolveHost): Promise<void> {
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) {
    if (isBlockedIp(bare)) throw new NetError("blocked address");
    return;
  }
  let addrs: string[];
  try {
    addrs = await resolve(bare);
  } catch {
    throw new NetError("dns lookup failed");
  }
  if (addrs.length === 0 || addrs.some(isBlockedIp)) throw new NetError("blocked address");
}

export function checkUrl(raw: string, allowHosts: readonly string[]): { url: URL; loopback: boolean } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new NetError("not a URL");
  }
  if (url.username || url.password) throw new NetError("URL must not include credentials");
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new NetError("URL must be http or https");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const loopback = isLoopbackHost(host);
  if (!loopback) {
    if (url.protocol !== "https:") throw new NetError("remote URL must be https");
    const allowed = new Set(allowHosts.map((h) => h.toLowerCase()));
    if (!allowed.has(host)) throw new NetError("host is not allowlisted");
    if (isIP(host) && isBlockedIp(host)) throw new NetError("blocked address");
  }
  return { url, loopback };
}

/**
 * Fetch that refuses private targets and redirects off the allowlist. `fetchFn` is for tests; the URL is still
 * checked first. shortcut: DNS is checked immediately before connect, not pinned for the whole socket.
 *
 * `trustAllowlist` skips the private-address DNS check for hosts already on `allowHosts`. Chart reads of a
 * SMART issuer do not resolve DNS, and a hospital proxy publishes that same issuer on a private or benchmark
 * address (198.18.0.0/15). Untrusted URLs still fail that check. A redirect onto any other host still fails.
 */
export async function safeFetch(
  raw: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    allowHosts: readonly string[];
    /** The caller has already pinned these hosts (the launching SMART iss). */
    trustAllowlist?: boolean;
    timeoutMs?: number;
    maxBytes?: number;
    fetchFn?: typeof fetch;
    resolve?: ResolveFn;
  },
): Promise<Response> {
  const fetchFn = init.fetchFn ?? fetch;
  const max = init.maxBytes ?? MAX_RESPONSE_BYTES;
  let url = raw;
  let method = init.method ?? "GET";
  let body = init.body;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const checked = checkUrl(url, init.allowHosts);
    if (!checked.loopback && !init.trustAllowlist)
      await assertResolved(checked.url.hostname, init.resolve ?? resolveHost);
    const res = await fetchFn(checked.url.href, {
      method,
      headers: init.headers,
      body: method === "GET" || method === "HEAD" ? undefined : body,
      redirect: "manual",
      signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new NetError("redirect without location");
      if (hop === MAX_REDIRECTS) throw new NetError("too many redirects");
      url = new URL(loc, checked.url).href;
      if (res.status === 303) {
        method = "GET";
        body = undefined;
      }
      continue;
    }
    // 204/205/304 reject a body, even an empty buffer. A 201 whose bytes are labeled gzip but are not
    // gzip makes arrayBuffer() throw ("terminated") after the server has already created the resource.
    // Keep the status and Location either way; callers decide success from the status, not the body.
    const headers = copyHeaders(res.headers);
    if (res.status === 204 || res.status === 205 || res.status === 304)
      return new Response(null, { status: res.status, headers });
    let buf: Buffer | null = null;
    try {
      buf = Buffer.from(await res.arrayBuffer());
    } catch {
      buf = null;
    }
    if (buf && buf.length > max) throw new NetError("response exceeds size cap");
    return new Response(buf && buf.length > 0 ? new Uint8Array(buf) : null, { status: res.status, headers });
  }
  throw new NetError("too many redirects");
}
