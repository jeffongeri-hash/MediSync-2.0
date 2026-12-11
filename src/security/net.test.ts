import { describe, expect, it } from "vitest";
import { checkUrl, isBlockedIp, NetError, safeFetch } from "@/security/net";

describe("outbound address checks", () => {
  it("blocks private, loopback, and link-local addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.9", "169.254.169.254", "198.18.128.10", "0.0.0.0", "::1", "fe80::1", "fd00::1"])
      expect(isBlockedIp(ip), ip).toBe(true);
    expect(isBlockedIp("93.184.216.34")).toBe(false);
    expect(isBlockedIp("2606:4700:4700::1111")).toBe(false);
  });

  it("allows loopback http and refuses remote http, credentials, and hosts off the allowlist", () => {
    expect(checkUrl("http://127.0.0.1:4020/fhir", []).loopback).toBe(true);
    expect(() => checkUrl("http://fhir.epic.com/api", ["fhir.epic.com"])).toThrow(/https/);
    expect(() => checkUrl("https://user:pw@fhir.epic.com/api", ["fhir.epic.com"])).toThrow(/credentials/);
    expect(() => checkUrl("https://evil.example/fhir", ["fhir.epic.com"])).toThrow(/allowlist/);
    expect(() => checkUrl("https://10.0.0.8/fhir", ["10.0.0.8"])).toThrow(/blocked/);
    expect(checkUrl("https://fhir.epic.com/api", ["fhir.epic.com"]).url.hostname).toBe("fhir.epic.com");
  });

  it("refuses a redirect off the allowlist and a resolved private address", async () => {
    const fetchFn = (async () =>
      new Response(null, { status: 302, headers: { location: "https://evil.example/fhir" } })) as unknown as typeof fetch;
    await expect(
      safeFetch("https://fhir.epic.com/api/FHIR/R4", {
        allowHosts: ["fhir.epic.com"],
        fetchFn,
        resolve: async () => ["93.184.216.34"],
      }),
    ).rejects.toThrow(NetError);
    await expect(
      safeFetch("https://fhir.epic.com/api", {
        allowHosts: ["fhir.epic.com"],
        fetchFn: (async () => new Response("ok")) as unknown as typeof fetch,
        resolve: async () => ["10.0.0.8"],
      }),
    ).rejects.toThrow(/blocked address/);
  });

  it("follows a redirect that stays on the allowlist", async () => {
    let calls = 0;
    const fetchFn = (async (url: string) => {
      calls++;
      if (calls === 1)
        return new Response(null, { status: 302, headers: { location: "https://fhir.epic.com/done" } });
      expect(url).toBe("https://fhir.epic.com/done");
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const res = await safeFetch("https://fhir.epic.com/start", {
      allowHosts: ["fhir.epic.com"],
      fetchFn,
      resolve: async () => ["93.184.216.34"],
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("sends POST and PUT bodies and keeps a 201 with an empty body and Location", async () => {
    const seen: { method?: string; body?: string }[] = [];
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      seen.push({ method: init?.method, body: typeof init?.body === "string" ? init.body : undefined });
      const created = seen.length === 1;
      return new Response(null, {
        status: created ? 201 : 200,
        headers: created ? { location: "https://fhir.epic.com/api/FHIR/R4/Condition/new-id" } : undefined,
      });
    }) as unknown as typeof fetch;
    const posted = await safeFetch("https://fhir.epic.com/api/FHIR/R4/Condition", {
      method: "POST",
      body: "{\"resourceType\":\"Condition\"}",
      allowHosts: ["fhir.epic.com"],
      fetchFn,
      resolve: async () => ["93.184.216.34"],
    });
    const put = await safeFetch("https://fhir.epic.com/api/FHIR/R4/AllergyIntolerance/a1", {
      method: "PUT",
      body: "{\"resourceType\":\"AllergyIntolerance\"}",
      allowHosts: ["fhir.epic.com"],
      fetchFn,
      resolve: async () => ["93.184.216.34"],
    });
    expect(seen.map((s) => [s.method, s.body])).toEqual([
      ["POST", "{\"resourceType\":\"Condition\"}"],
      ["PUT", "{\"resourceType\":\"AllergyIntolerance\"}"],
    ]);
    expect(posted.status).toBe(201);
    expect(posted.ok).toBe(true);
    expect(posted.headers.get("location")).toContain("/Condition/new-id");
    expect(put.status).toBe(200);
  });

  it("keeps the status when the body cannot be decoded or the status forbids a body", async () => {
    const broken = new Response("x", {
      status: 201,
      headers: { location: "https://fhir.epic.com/api/FHIR/R4/Condition/abc" },
    });
    Object.defineProperty(broken, "arrayBuffer", { value: async () => { throw new TypeError("terminated"); } });
    const created = await safeFetch("https://fhir.epic.com/api/FHIR/R4/Condition", {
      method: "POST",
      body: "{}",
      allowHosts: ["fhir.epic.com"],
      fetchFn: (async () => broken) as unknown as typeof fetch,
      resolve: async () => ["93.184.216.34"],
    });
    expect(created.status).toBe(201);
    expect(created.headers.get("location")).toContain("/Condition/abc");

    const empty = await safeFetch("https://fhir.epic.com/api/FHIR/R4/Condition/abc", {
      method: "PUT",
      body: "{}",
      allowHosts: ["fhir.epic.com"],
      fetchFn: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
      resolve: async () => ["93.184.216.34"],
    });
    expect(empty.status).toBe(204);
    expect(empty.ok).toBe(true);
  });

  it("allows a proxy address only for an allowlisted host, and still refuses other hosts and redirects", async () => {
    const proxy = async () => ["198.18.128.10"];
    const ok = await safeFetch("https://fhir-ehr-code.cerner.com/r4/tenant/Condition", {
      method: "POST",
      body: "{}",
      allowHosts: ["fhir-ehr-code.cerner.com"],
      trustAllowlist: true,
      fetchFn: (async () => new Response(null, { status: 201 })) as unknown as typeof fetch,
      resolve: proxy,
    });
    expect(ok.status).toBe(201);
    await expect(
      safeFetch("https://fhir-ehr-code.cerner.com/r4/tenant/Condition", {
        allowHosts: ["fhir-ehr-code.cerner.com"],
        fetchFn: (async () => new Response("x")) as unknown as typeof fetch,
        resolve: proxy,
      }),
    ).rejects.toThrow(/blocked address/);
    await expect(
      safeFetch("https://evil.example/Condition", {
        allowHosts: ["fhir-ehr-code.cerner.com"],
        trustAllowlist: true,
        fetchFn: (async () => new Response("x")) as unknown as typeof fetch,
        resolve: proxy,
      }),
    ).rejects.toThrow(/allowlist/);
    await expect(
      safeFetch("https://fhir-ehr-code.cerner.com/r4/tenant/Condition", {
        method: "POST",
        body: "{}",
        allowHosts: ["fhir-ehr-code.cerner.com"],
        trustAllowlist: true,
        fetchFn: (async () =>
          new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest" } })) as unknown as typeof fetch,
        resolve: proxy,
      }),
    ).rejects.toThrow(/allowlist/);
  });
});
