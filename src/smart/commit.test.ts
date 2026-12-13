import { describe, expect, it } from "vitest";
import { setLogSink } from "@/log";
import { commitAuditDetails, postAcceptedWrites, writtenItemIds } from "@/smart/commit";

const entry = {
  request: { method: "POST" as const, url: "Condition" },
  resource: { resourceType: "Condition", subject: { reference: "Patient/p1" } },
};

const iss = "https://fhir.epic.com/api/FHIR/R4";
const resolve = async () => ["93.184.216.34"];

describe("commit accepted lines", () => {
  it("queues every line when the launch has no write token", async () => {
    const result = await postAcceptedWrites({ iss: "http://127.0.0.1:9/fhir", token: null, entries: [entry] });
    expect(result.sent).toBe(0);
    expect(result.queued).toBe(1);
    expect(result.results[0]).toMatchObject({ ok: false, error: "no write token" });
  });

  it("records a 201 Location and an OperationOutcome on failure", async () => {
    const fetchFn = (async (url: string) => {
      if (String(url).endsWith("/Condition"))
        return new Response(null, { status: 201, headers: { location: `${iss}/Condition/p77025639` } });
      return new Response(
        JSON.stringify({
          resourceType: "OperationOutcome",
          issue: [{ severity: "error", code: "invalid", diagnostics: "Unknown immunization code" }],
        }),
        { status: 422, headers: { "content-type": "application/fhir+json" } },
      );
    }) as unknown as typeof fetch;
    const result = await postAcceptedWrites({
      iss,
      token: "tok",
      entries: [entry, { ...entry, request: { method: "POST", url: "Immunization" }, resource: { resourceType: "Immunization" } }],
      fetchFn,
      resolve,
    });
    expect(result.sent).toBe(1);
    expect(result.queued).toBe(1);
    expect(result.results[0]).toMatchObject({
      method: "POST",
      resourceType: "Condition",
      status: 201,
      ok: true,
      createdId: "p77025639",
      error: null,
    });
    expect(result.results[1]).toMatchObject({
      status: 422,
      ok: false,
      error: "Unknown immunization code",
    });
  });

  it("prefers a specific OperationOutcome diagnostic over Invalid request and keeps the field path", async () => {
    const fetchFn = (async () =>
      new Response(
        JSON.stringify({
          resourceType: "OperationOutcome",
          issue: [
            {
              severity: "error",
              code: "invalid",
              details: { text: "Invalid request" },
              diagnostics: "note.authorReference is not allowed on update",
              expression: ["AllergyIntolerance.note[0].authorReference"],
            },
          ],
        }),
        { status: 400, headers: { "content-type": "application/fhir+json" } },
      )) as unknown as typeof fetch;
    const result = await postAcceptedWrites({ iss, token: "tok", entries: [entry], fetchFn, resolve });
    expect(result.results[0]?.error).toBe(
      "note.authorReference is not allowed on update — AllergyIntolerance.note[0].authorReference",
    );
  });

  it("sends If-Match on PUT and keeps the target's note", async () => {
    const calls: { method?: string; ifMatch?: string | null; body?: string }[] = [];
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        method: init?.method,
        ifMatch: headers.get("if-match"),
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (init?.method === "GET") {
        return new Response(
          JSON.stringify({
            resourceType: "AllergyIntolerance",
            id: "12780529",
            meta: { versionId: "14960467" },
            patient: { reference: "Patient/12724066" },
            note: [{ text: "confirmed in chart" }],
            code: { text: "Old" },
          }),
          {
            status: 200,
            headers: { etag: 'W/"265ab8bef9e98fff641b4836accc188d"', "content-type": "application/fhir+json" },
          },
        );
      }
      return new Response(null, { status: 200, headers: { location: `${iss}/AllergyIntolerance/12780529` } });
    }) as unknown as typeof fetch;
    const result = await postAcceptedWrites({
      iss,
      token: "tok",
      entries: [
        {
          request: { method: "PUT", url: "AllergyIntolerance/12780529" },
          resource: {
            resourceType: "AllergyIntolerance",
            id: "12780529",
            patient: { reference: "Patient/12724066" },
            code: { text: "PENICILLINS" },
          },
          versionId: "1",
        },
      ],
      fetchFn,
      resolve,
    });
    expect(calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
    expect(calls[1]?.ifMatch).toBe('W/"14960467"');
    const sent = JSON.parse(calls[1]!.body!);
    expect(sent.note).toEqual([{ text: "confirmed in chart" }]);
    expect(sent.code).toEqual({ text: "PENICILLINS" });
    expect(sent.meta).toBeUndefined();
    expect(result.results[0]).toMatchObject({ ok: true, status: 200, createdId: "12780529" });
  });

  it("writes to an allowlisted issuer that resolves to a proxy address and refuses a redirect off it", async () => {
    const cerner = "https://fhir-ehr-code.cerner.com/r4/ec2458f2-1e24-41c8-b71b-0e701af7583d";
    const sent: string[] = [];
    const result = await postAcceptedWrites({
      iss: cerner,
      token: "tok",
      entries: [entry],
      fetchFn: (async (url: string) => {
        sent.push(String(url));
        return new Response(null, { status: 201, headers: { location: `${cerner}/Condition/p77025639` } });
      }) as unknown as typeof fetch,
      resolve: async () => ["198.18.128.10"],
    });
    expect(sent[0]).toBe(`${cerner}/Condition`);
    expect(result.results[0]).toMatchObject({ ok: true, status: 201, createdId: "p77025639", error: null });

    const redirected = await postAcceptedWrites({
      iss: cerner,
      token: "tok",
      entries: [entry],
      fetchFn: (async () =>
        new Response(null, { status: 302, headers: { location: "https://evil.example/Condition" } })) as unknown as typeof fetch,
      resolve: async () => ["198.18.128.14"],
    });
    expect(redirected.results[0]).toMatchObject({ ok: false, status: null });
    expect(redirected.results[0]?.error).toMatch(/allowlist/);
  });

  it("puts an Oracle allergy without the existing note's author", async () => {
    const cerner = "https://fhir-ehr-code.cerner.com/r4/ec2458f2-1e24-41c8-b71b-0e701af7583d";
    let put = "";
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      if (init?.method === "GET") {
        return new Response(
          JSON.stringify({
            resourceType: "AllergyIntolerance",
            id: "12780529",
            meta: { versionId: "14960467" },
            patient: { reference: "Patient/12724066" },
            code: { coding: [{ system: "http://snomed.info/sct", code: "764146007", display: "Penicillin" }], text: "Penicillin" },
            note: [
              {
                id: "14960469",
                authorReference: { reference: "Practitioner/1" },
                time: "2025-07-17T11:05:12Z",
                text: " Added via CheckinAsyst",
              },
            ],
          }),
          { status: 200, headers: { etag: 'W/"14960467"', "content-type": "application/fhir+json" } },
        );
      }
      put = typeof init?.body === "string" ? init.body : "";
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    const result = await postAcceptedWrites({
      iss: cerner,
      token: "tok",
      entries: [
        {
          request: { method: "PUT", url: "AllergyIntolerance/12780529" },
          resource: {
            resourceType: "AllergyIntolerance",
            patient: { reference: "Patient/12724066" },
            code: { text: "PENICILLINS", coding: [{ system: "http://snomed.info/sct", code: "764146007", display: "PENICILLINS" }] },
            criticality: "high",
          },
        },
      ],
      fetchFn,
      resolve: async () => ["198.18.128.10"],
    });
    const body = JSON.parse(put) as { note: unknown; code: { coding: unknown[] } };
    expect(body.note).toEqual([{ id: "14960469", text: " Added via CheckinAsyst" }]);
    expect(body.code.coding).toEqual([{ system: "http://snomed.info/sct", code: "764146007", display: "PENICILLINS" }]);
    expect(put).not.toContain("authorReference");
    expect(result.results[0]).toMatchObject({ ok: true, status: 200 });
  });

  it("does not post a medication that has no encounter on the launching chart", async () => {
    const result = await postAcceptedWrites({
      iss,
      token: "tok",
      entries: [
        {
          request: { method: "POST", url: "MedicationRequest" },
          resource: { resourceType: "MedicationRequest", medicationCodeableConcept: { text: "albuterol" } },
        },
      ],
      fetchFn: (async () => new Response(null, { status: 201 })) as unknown as typeof fetch,
      resolve,
    });
    expect(result).toMatchObject({ sent: 0, queued: 1 });
    expect(result.results[0]?.error).toMatch(/no encounter/);
  });

  it("remembers lines already written and prefers a coding display over Invalid request", async () => {
    expect(writtenItemIds([{ written: "item-a,item-b" }, { written: "item-b,item-c" }])).toEqual(
      new Set(["item-a", "item-b", "item-c"]),
    );
    const result = await postAcceptedWrites({
      iss,
      token: "tok",
      entries: [entry],
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            resourceType: "OperationOutcome",
            issue: [
              {
                severity: "error",
                code: "invalid",
                details: {
                  text: "Invalid request",
                  coding: [{ display: "Unsupported field dosageInstruction.timing.code" }],
                },
              },
            ],
          }),
          { status: 400 },
        )) as unknown as typeof fetch,
      resolve,
    });
    expect(result.results[0]?.error).toBe("Unsupported field dosageInstruction.timing.code");
  });

  it("keeps the outbound medication and the raw 400 body, with the token removed", async () => {
    const lines: string[] = [];
    const restore = setLogSink((line) => lines.push(line));
    const result = await postAcceptedWrites({
      iss,
      token: "secret-token",
      entries: [
        {
          request: { method: "POST", url: "MedicationRequest" },
          resource: {
            resourceType: "MedicationRequest",
            status: "active",
            intent: "order",
            reportedBoolean: true,
            medicationCodeableConcept: { text: "influenza virus trivalent vaccine (FLUZONE) injection 0.5 mL" },
            subject: { reference: "Patient/12724066" },
            encounter: { reference: "Encounter/97953477" },
          },
        },
      ],
      fetchFn: (async () =>
        new Response(JSON.stringify({ resourceType: "OperationOutcome", issue: [{ diagnostics: "Invalid request" }], access_token: "secret-token" }), {
          status: 400,
          headers: { "content-type": "application/fhir+json" },
        })) as unknown as typeof fetch,
      resolve,
    });
    restore();
    expect(result.results[0]?.error).toBe("Invalid request");
    expect(result.results[0]?.payload).toContain("FLUZONE");
    expect(result.results[0]?.response).toContain("OperationOutcome");
    const details = commitAuditDetails(result, { hasToken: true, written: "" });
    expect(details.payload).toContain("MedicationRequest");
    expect(details.response).toContain("OperationOutcome");
    expect(JSON.stringify(details)).not.toContain("secret-token");
    expect(lines.join("\n")).toContain("smart_write_rejected");
    expect(lines.join("\n")).toContain("FLUZONE");
    expect(lines.join("\n")).not.toContain("secret-token");
  });
});
