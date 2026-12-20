import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  clearTokenCache,
  clientAssertion,
  clientCredentialsToken,
  passwordGrantToken,
} from "@/export/oauth";
import { postTransaction } from "@/export/deliver";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

describe("SMART backend services", () => {
  it("signs an RS384 client assertion", () => {
    const jwt = clientAssertion("medisync", "https://fhir.epic.com/oauth2/token", pem);
    expect(jwt.split(".")).toHaveLength(3);
    const header = JSON.parse(Buffer.from(jwt.split(".")[0]!, "base64url").toString());
    expect(header).toEqual({ alg: "RS384", typ: "JWT" });
  });

  it("sends the bearer token and does not echo the secret", async () => {
    clearTokenCache();
    let auth = "";
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      if (body.includes("grant_type")) {
        expect(body).toContain("client_secret=s3cret");
        return new Response(JSON.stringify({ access_token: "tok-1", expires_in: 60 }));
      }
      auth = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(
        JSON.stringify({
          resourceType: "Bundle",
          type: "transaction-response",
          entry: [
            { response: { status: "201 Created", location: "Patient/rx-1" } },
            { response: { status: "201 Created", location: "Condition/rx-2" } },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const bundle = JSON.stringify({
      resourceType: "Bundle",
      type: "transaction",
      entry: [{}, {}],
    });
    const d = await postTransaction(
      {
        name: "epic",
        label: "Epic",
        url: "https://fhir.epic.com/api/FHIR/R4",
        profile: "epic",
        remote: true,
        auth: {
          tokenUrl: "https://fhir.epic.com/oauth2/token",
          clientId: "medisync",
          clientSecret: "s3cret",
        },
      },
      bundle,
      {
        fetchFn,
        resolve: async () => ["93.184.216.34"],
        env: { NODE_ENV: "production", DEMO_MODE: "0" },
      },
    );
    expect(d.error).toBeNull();
    expect(auth).toBe("Bearer tok-1");
    expect(d.error ?? "").not.toContain("s3cret");
  });

  it("reports a refused token without the response body", async () => {
    clearTokenCache();
    const fetchFn = (async () =>
      new Response(
        JSON.stringify({ error: "invalid_client", error_description: "s3cret leaked" }),
        {
          status: 401,
        },
      )) as unknown as typeof fetch;
    await expect(
      clientCredentialsToken(
        {
          tokenUrl: "https://fhir.epic.com/oauth2/token",
          clientId: "other",
          clientSecret: "s3cret",
        },
        { allowHosts: ["fhir.epic.com"], fetchFn, resolve: async () => ["93.184.216.34"] },
      ),
    ).rejects.toThrow(/HTTP 401/);
  });

  it("sends an OpenEMR password grant and does not echo the password", async () => {
    clearTokenCache();
    let body = "";
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      body = String(init?.body ?? "");
      return new Response(
        JSON.stringify({ error: "invalid_grant", error_description: "s3cret-openemr leaked" }),
        {
          status: 401,
        },
      );
    }) as unknown as typeof fetch;
    await expect(
      passwordGrantToken(
        {
          grant: "password",
          tokenUrl: "http://localhost:8300/oauth2/default/token",
          clientId: "medisync",
          clientSecret: "s3cret-openemr",
          username: "admin",
          password: "s3cret-openemr",
          scopes: "openid api:oemr",
        },
        { allowHosts: ["localhost"], fetchFn },
      ),
    ).rejects.toThrow(/HTTP 401/);
    expect(body).toContain("grant_type=password");
    expect(body).toContain("user_role=users");
    expect(body).toContain("client_secret=s3cret-openemr");
    expect(body).not.toContain("leaked");
  });
});
