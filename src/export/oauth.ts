// SMART Backend Services (client credentials). A private key sends a JWT assertion (RS384). A client secret
// sends the secret. The token response body is never returned to callers, only the access token.
import { createSign, randomUUID } from "node:crypto";
import type { ResolveFn } from "@/security/net";
import { NetError, safeFetch } from "@/security/net";

export type TargetAuth = {
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  privateKey?: string;
  scopes?: string;
};

const b64url = (buf: Buffer | string) =>
  Buffer.from(buf).toString("base64url");

export function clientAssertion(clientId: string, tokenUrl: string, privateKeyPem: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS384", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      iss: clientId,
      sub: clientId,
      aud: tokenUrl,
      exp: now + 300,
      jti: randomUUID(),
    }),
  );
  const data = `${header}.${payload}`;
  const sig = createSign("RSA-SHA384").update(data).sign(privateKeyPem);
  return `${data}.${b64url(sig)}`;
}

const cache = new Map<string, { token: string; exp: number }>();

export async function clientCredentialsToken(
  auth: TargetAuth,
  deps: { allowHosts: readonly string[]; fetchFn?: typeof fetch; resolve?: ResolveFn } ,
): Promise<string> {
  const key = `${auth.clientId}\n${auth.tokenUrl}`;
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now() + 30_000) return hit.token;
  const form = new URLSearchParams({ grant_type: "client_credentials" });
  if (auth.scopes) form.set("scope", auth.scopes);
  if (auth.privateKey) {
    form.set("client_assertion_type", "urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
    form.set("client_assertion", clientAssertion(auth.clientId, auth.tokenUrl, auth.privateKey));
  } else if (auth.clientSecret) {
    form.set("client_id", auth.clientId);
    form.set("client_secret", auth.clientSecret);
  } else {
    throw new NetError("authorization is not configured");
  }
  let res: Response;
  try {
    res = await safeFetch(auth.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: form.toString(),
      allowHosts: deps.allowHosts,
      fetchFn: deps.fetchFn,
      resolve: deps.resolve,
    });
  } catch (err) {
    if (err instanceof NetError) throw err;
    throw new NetError("authorization failed");
  }
  const body = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
  if (!res.ok || !body || typeof body.access_token !== "string" || body.access_token.length === 0)
    throw new NetError(`authorization failed (HTTP ${res.status})`);
  const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 300;
  cache.set(key, { token: body.access_token, exp: Date.now() + expiresIn * 1000 });
  return body.access_token;
}

/** Test hook. */
export function clearTokenCache(): void {
  cache.clear();
}
