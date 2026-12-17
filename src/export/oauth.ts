// SMART Backend Services (client credentials) and OpenEMR's password grant. A private key sends a JWT
// assertion (RS384). A client secret sends the secret. The token response body is never returned to callers,
// only the access token, and errors name the HTTP status, never the body.
import { createHash, createSign, randomUUID } from "node:crypto";
import type { ResolveFn } from "@/security/net";
import { NetError, safeFetch } from "@/security/net";

/** FHIR targets: SMART Backend Services. */
export type ClientCredentialsAuth = {
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  privateKey?: string;
  scopes?: string;
};

/** OpenEMR Standard API: OAuth2 password grant with user_role=users (API_README for 7.0.3). */
export type PasswordGrantAuth = {
  grant: "password";
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  username: string;
  password: string;
  scopes?: string;
};

/** OpenMRS REST and FHIR: HTTP Basic, no token endpoint. */
export type BasicAuth = {
  grant: "basic";
  username: string;
  password: string;
};

export type TargetAuth = ClientCredentialsAuth | PasswordGrantAuth | BasicAuth;

export function isPasswordGrant(auth: TargetAuth): auth is PasswordGrantAuth {
  return "grant" in auth && auth.grant === "password";
}

export function isBasicAuth(auth: TargetAuth): auth is BasicAuth {
  return "grant" in auth && auth.grant === "basic";
}

/** Token endpoint host, when this auth mode has one. Basic auth does not. */
export function authTokenUrl(auth: TargetAuth | null | undefined): string | null {
  if (!auth || !("tokenUrl" in auth)) return null;
  return auth.tokenUrl;
}

const b64url = (buf: Buffer | string) => Buffer.from(buf).toString("base64url");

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
  auth: ClientCredentialsAuth,
  deps: { allowHosts: readonly string[]; fetchFn?: typeof fetch; resolve?: ResolveFn },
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
  const body = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    expires_in?: unknown;
  } | null;
  if (!res.ok || !body || typeof body.access_token !== "string" || body.access_token.length === 0)
    throw new NetError(`authorization failed (HTTP ${res.status})`);
  const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 300;
  cache.set(key, { token: body.access_token, exp: Date.now() + expiresIn * 1000 });
  return body.access_token;
}

/** OpenEMR user-context access. client_secret is sent in the body, which a confidential 7.0.3 client accepts. */
export async function passwordGrantToken(
  auth: PasswordGrantAuth,
  deps: { allowHosts: readonly string[]; fetchFn?: typeof fetch; resolve?: ResolveFn },
): Promise<string> {
  const key = `pw\n${auth.clientId}\n${auth.tokenUrl}\n${auth.username}\n${createHash("sha256").update(auth.password).digest("hex")}`;
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now() + 30_000) return hit.token;
  const form = new URLSearchParams({
    grant_type: "password",
    client_id: auth.clientId,
    client_secret: auth.clientSecret,
    user_role: "users",
    username: auth.username,
    password: auth.password,
  });
  if (auth.scopes) form.set("scope", auth.scopes);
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
  const body = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    expires_in?: unknown;
  } | null;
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
