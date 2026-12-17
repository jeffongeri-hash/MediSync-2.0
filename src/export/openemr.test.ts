import { beforeEach, describe, expect, it } from "vitest";
import { clearTokenCache } from "@/export/oauth";
import { countPhrase, documentSummary } from "@/export/chart-note";
import { deliverOpenEmr, mapMedication, mapPatient, mapVital } from "@/export/openemr";
import type { TransferTarget } from "@/export/deliver";

const SECRET = "s3cret-openemr";
const NOTE = "Transferred progress note";
const target: TransferTarget = {
  name: "openemr",
  label: "OpenEMR",
  url: "http://localhost:8300/apis/default",
  profile: "us-core",
  kind: "openemr",
  auth: {
    grant: "password",
    tokenUrl: "http://localhost:8300/oauth2/default/token",
    clientId: "medisync",
    clientSecret: SECRET,
    username: "admin",
    password: SECRET,
    scopes: "openid api:oemr",
  },
};

const bundle = JSON.stringify({
  resourceType: "Bundle",
  type: "transaction",
  timestamp: "2026-03-15T18:00:00Z",
  entry: [
    {
      fullUrl: "urn:uuid:patient",
      resource: {
        resourceType: "Patient",
        name: [{ use: "official", family: "Haley279", given: ["Arline53", "Q"] }],
        gender: "female",
        birthDate: "1973-02-15",
        address: [
          {
            use: "home",
            line: ["857 Hintz Row"],
            city: "Hanson",
            state: "MA",
            postalCode: "02341",
            country: "US",
          },
        ],
        telecom: [{ system: "phone", value: "555-982-1236" }],
        extension: [
          {
            url: "http://hl7.org/fhir/us/core/StructureDefinition/us-core-race",
            extension: [{ url: "ombCategory", valueCoding: { code: "2106-3" } }],
          },
          {
            url: "http://hl7.org/fhir/us/core/StructureDefinition/us-core-ethnicity",
            extension: [{ url: "ombCategory", valueCoding: { code: "2186-5" } }],
          },
        ],
      },
    },
    {
      resource: {
        resourceType: "Condition",
        code: {
          text: "Essential hypertension",
          coding: [
            {
              system: "http://snomed.info/sct",
              code: "59621000",
              display: "Essential hypertension",
            },
            { system: "http://hl7.org/fhir/sid/icd-10-cm", code: "I10" },
          ],
        },
        onsetDateTime: "2020-01-02T15:04:05Z",
        clinicalStatus: { coding: [{ code: "active" }] },
      },
    },
    {
      resource: {
        resourceType: "Condition",
        verificationStatus: { coding: [{ code: "entered-in-error" }] },
        code: { text: "Should not be written" },
      },
    },
    {
      resource: {
        resourceType: "AllergyIntolerance",
        code: { text: "Peanuts" },
        onsetDateTime: "2019-04-01",
        category: ["food"],
      },
    },
    {
      fullUrl: "urn:uuid:med",
      resource: { resourceType: "Medication", code: { text: "Lisinopril" } },
    },
    {
      resource: {
        resourceType: "MedicationRequest",
        medicationReference: { reference: "urn:uuid:med" },
        authoredOn: "2021-06-01T08:30:00Z",
        status: "active",
      },
    },
    {
      resource: {
        resourceType: "MedicationStatement",
        medicationCodeableConcept: { text: "Lisinopril" },
        status: "completed",
      },
    },
    {
      resource: {
        resourceType: "Provenance",
        agent: [{ who: { display: "Source system: synthea" } }],
      },
    },
    {
      resource: {
        resourceType: "DocumentReference",
        type: { text: "Progress note" },
        content: [
          {
            attachment: {
              contentType: "text/plain",
              title: "Progress note",
              data: Buffer.from(NOTE).toString("base64"),
            },
          },
        ],
      },
    },
    {
      resource: {
        resourceType: "Observation",
        effectiveDateTime: "2024-05-01",
        code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
        component: [
          {
            code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] },
            valueQuantity: { value: 120, code: "mm[Hg]" },
          },
          {
            code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] },
            valueQuantity: { value: 80, code: "mm[Hg]" },
          },
        ],
      },
    },
    {
      resource: {
        resourceType: "Observation",
        effectiveDateTime: "2024-05-01",
        code: { coding: [{ system: "http://loinc.org", code: "29463-7" }] },
        valueQuantity: { value: 80, code: "kg" },
      },
    },
    {
      resource: {
        resourceType: "Observation",
        effectiveDateTime: "2020-01-01",
        code: { coding: [{ system: "http://loinc.org", code: "8867-4" }] },
        valueQuantity: { value: 40, code: "/min" },
      },
    },
  ],
});

type Call = { url: string; method: string; body: string; auth: string };

function memoryOpenEmr(opts?: { failProblemPost?: boolean }) {
  const calls: Call[] = [];
  const patients: Record<string, unknown>[] = [];
  const problems = new Map<string, Record<string, unknown>[]>();
  const allergies = new Map<string, Record<string, unknown>[]>();
  const meds = new Map<string, Record<string, unknown>[]>();
  let nextPid = 1;
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = String(init?.body ?? "");
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    calls.push({ url, method, body, auth });
    const u = new URL(url);
    if (u.pathname.endsWith("/token"))
      return json(200, { access_token: "tok-oe", expires_in: 120 });
    const path = u.pathname.replace(/^\/apis\/default/, "");
    if (path === "/api/patient" && method === "GET") {
      const hits = patients.filter(
        (p) => p.fname === u.searchParams.get("fname") && p.lname === u.searchParams.get("lname"),
      );
      return json(200, {
        data: hits.map((p) => ({ ...p, DOB: `${String(p.DOB).slice(0, 10)} 00:00:00` })),
      });
    }
    if (path === "/api/patient" && method === "POST") {
      const row = { ...JSON.parse(body), pid: nextPid, uuid: `pu-${nextPid}` };
      nextPid += 1;
      patients.push(row);
      return json(201, { data: { pid: row.pid, uuid: row.uuid } });
    }
    const problem = /^\/api\/patient\/([^/]+)\/medical_problem$/.exec(path);
    if (problem && method === "GET") return json(200, { data: problems.get(problem[1]!) ?? [] });
    if (problem && method === "POST") {
      if (opts?.failProblemPost) return json(400, { validationErrors: { title: "no" } });
      const row = JSON.parse(body) as Record<string, unknown>;
      problems.set(problem[1]!, [...(problems.get(problem[1]!) ?? []), row]);
      return json(201, { data: { uuid: "pr-1" } });
    }
    const allergy = /^\/api\/patient\/([^/]+)\/allergy$/.exec(path);
    if (allergy && method === "GET") return json(200, { data: allergies.get(allergy[1]!) ?? [] });
    if (allergy && method === "POST") {
      const row = JSON.parse(body) as Record<string, unknown>;
      allergies.set(allergy[1]!, [...(allergies.get(allergy[1]!) ?? []), row]);
      return json(201, { data: { uuid: "al-1" } });
    }
    const medication = /^\/api\/patient\/([^/]+)\/medication$/.exec(path);
    if (medication && method === "GET") return json(200, { data: meds.get(medication[1]!) ?? [] });
    if (medication && method === "POST") {
      const row = JSON.parse(body) as Record<string, unknown>;
      meds.set(medication[1]!, [...(meds.get(medication[1]!) ?? []), row]);
      return json(201, { data: { id: 1 } });
    }
    if (/\/encounter$/.test(path) && method === "POST")
      return json(201, { data: { eid: 9, euuid: "enc-9" } });
    if (path.endsWith("/soap_note") && method === "POST") return json(201, { data: { id: 3 } });
    if (path.endsWith("/vital") && method === "POST") return json(201, { data: { id: 4 } });
    return json(404, {});
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

const posted = (calls: Call[], path: string) =>
  calls
    .filter((c) => c.method === "POST" && c.url.includes(path))
    .map((c) => (c.body.startsWith("{") ? JSON.parse(c.body) : c.body));

describe("OpenEMR delivery", () => {
  beforeEach(() => clearTokenCache());

  it("counts documents by type and pluralizes a single allergy", () => {
    expect(
      documentSummary([
        "Progress Notes",
        "Telephone Encounter",
        "Progress Notes",
        "Progress Notes",
        "Significant Event",
      ]),
    ).toBe("Documents: 3 Progress Notes, 1 Significant Event, 1 Telephone Encounter");
    expect(countPhrase(1, "allergy", "allergies")).toBe("1 allergy");
    expect(countPhrase(2, "problem", "problems")).toBe("2 problems");
  });

  it("maps demographics, a dated problem, and the latest vitals", () => {
    const mapped = mapPatient(JSON.parse(bundle).entry[0].resource);
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(mapped.body).toMatchObject({
      fname: "Arline53",
      mname: "Q",
      lname: "Haley279",
      DOB: "1973-02-15",
      sex: "Female",
      race: "white",
      ethnicity: "not_hisp_or_latin",
      state: "MA",
      country_code: "US",
    });
    const vital = mapVital([
      JSON.parse(bundle).entry[9].resource,
      JSON.parse(bundle).entry[10].resource,
      JSON.parse(bundle).entry[11].resource,
    ]);
    expect(vital?.body).toEqual({ bps: "120", bpd: "80", weight: "176.4" });
    expect(
      mapPatient({
        resourceType: "Patient",
        birthDate: "1973",
        name: [{ family: "A", given: ["B"] }],
      }),
    ).toEqual({
      ok: false,
    });
  });

  it("writes the bundle, skips duplicates on a second send, and keeps secrets out of the report", async () => {
    const mock = memoryOpenEmr();
    const first = await deliverOpenEmr(target, bundle, { fetchFn: mock.fetchFn });
    expect(first.error).toBeNull();
    expect(first.targetPatientId).toBe("pu-1");
    expect(first.created).toMatchObject({
      Patient: 1,
      Condition: 1,
      AllergyIntolerance: 1,
      MedicationRequest: 1,
    });
    expect(first.created.MedicationStatement).toBeUndefined();
    expect(first.outcomes?.find((o) => o.resourceType === "MedicationStatement")?.result).toBe(
      "skipped-duplicate",
    );
    expect(first.outcomes?.some((o) => o.result === "failed")).toBe(false);

    const token = mock.calls.find((c) => c.url.endsWith("/token"));
    expect(token?.body).toContain("grant_type=password");
    expect(token?.body).toContain("user_role=users");
    expect(
      mock.calls.filter((c) => c.url.includes("/api/")).every((c) => c.auth === "Bearer tok-oe"),
    ).toBe(true);

    const [patient] = posted(mock.calls, "/api/patient");
    expect(patient).toMatchObject({
      fname: "Arline53",
      lname: "Haley279",
      sex: "Female",
      DOB: "1973-02-15",
    });
    const [problem] = posted(mock.calls, "/medical_problem");
    expect(problem).toMatchObject({
      title: "Essential hypertension",
      begdate: "2020-01-02",
      diagnosis: "ICD10:I10;SNOMED-CT:59621000",
    });
    expect(String(problem.begdate)).not.toContain("T");
    const [allergy] = posted(mock.calls, "/allergy");
    expect(allergy.begdate).toBe("2019-04-01 00:00:00");
    const medUrls = mock.calls
      .filter((c) => c.method === "POST" && c.url.includes("/medication"))
      .map((c) => c.url);
    expect(medUrls).toEqual(["http://localhost:8300/apis/default/api/patient/1/medication"]);
    expect(medUrls[0]).not.toContain("pu-1");
    const [encounter] = posted(mock.calls, "/encounter");
    expect(encounter.reason).toBe("MediSync transfer from synthea");
    expect(encounter.date).toBe("2026-03-15");
    expect(encounter.facility_id).toBe("3");
    const [note] = posted(mock.calls, "/soap_note");
    expect(note.subjective).toContain("synthea");
    expect(note.objective).toBe("Documents: 1 Progress note");
    expect(note.assessment).toContain("1 allergy");
    expect(note.assessment).not.toContain("1 allergies");
    expect(note.subjective.length).toBeGreaterThan(1);
    const [vital] = posted(mock.calls, "/vital");
    expect(vital).toEqual({ bps: "120", bpd: "80", weight: "176.4" });
    expect(
      posted(mock.calls, "/medical_problem").some((b) => JSON.stringify(b).includes("Should not")),
    ).toBe(false);

    const report = JSON.stringify(first);
    expect(report).not.toContain(SECRET);
    expect(report).not.toContain("Haley279");
    expect(report).not.toContain(NOTE);

    const before = mock.calls.length;
    const second = await deliverOpenEmr(target, bundle, { fetchFn: mock.fetchFn });
    expect(second.error).toBeNull();
    expect(second.targetPatientId).toBe("pu-1");
    expect(second.outcomes?.find((o) => o.api === "patient")?.result).toBe("skipped-duplicate");
    expect(second.outcomes?.find((o) => o.api === "medical_problem")?.result).toBe(
      "skipped-duplicate",
    );
    expect(second.outcomes?.find((o) => o.api === "allergy")?.result).toBe("skipped-duplicate");
    const again = mock.calls.slice(before);
    expect(again.filter((c) => c.method === "POST" && c.url.endsWith("/api/patient"))).toHaveLength(
      0,
    );
    expect(
      again.filter((c) => c.method === "POST" && c.url.includes("/medical_problem")),
    ).toHaveLength(0);
    expect(
      again.filter(
        (c) =>
          c.method === "POST" &&
          c.url.includes("/encounter") &&
          !c.url.includes("soap") &&
          !c.url.includes("vital"),
      ),
    ).toHaveLength(1);
  });

  it("records a failed problem and still writes the allergy", async () => {
    clearTokenCache();
    const mock = memoryOpenEmr({ failProblemPost: true });
    const delivery = await deliverOpenEmr(target, bundle, { fetchFn: mock.fetchFn });
    expect(delivery.error).toMatch(/resources failed/);
    expect(delivery.outcomes?.find((o) => o.api === "medical_problem")).toMatchObject({
      result: "failed",
      httpStatus: 400,
    });
    expect(delivery.outcomes?.find((o) => o.api === "allergy")?.result).toBe("created");
    expect(JSON.stringify(delivery)).not.toContain("Haley279");
  });

  it("posts after a null 404 list, uses a reference display, and closes a stopped medication", async () => {
    clearTokenCache();
    const display = "famotidine (PEPCID) 20 MG PO TABS";
    const mapped = mapMedication(
      {
        resourceType: "MedicationRequest",
        status: "active",
        medicationReference: { reference: "Medication/e4a3", display },
        authoredOn: "2021-06-01",
      },
      new Map(),
      "2026-03-15",
    );
    expect(mapped.ok && mapped.body).toMatchObject({ title: display, enddate: null });
    const stopped = mapMedication(
      {
        resourceType: "MedicationRequest",
        status: "stopped",
        medicationReference: { display: "lisinopril 10 MG PO TABS" },
      },
      new Map(),
      "2026-03-15",
    );
    expect(stopped.ok && stopped.body.enddate).toBe("2026-03-15 00:00:00");

    const text = JSON.stringify({
      resourceType: "Bundle",
      type: "transaction",
      timestamp: "2026-03-15T00:00:00Z",
      entry: [
        {
          resource: {
            resourceType: "Patient",
            name: [{ use: "official", family: "Haley279", given: ["Arline53"] }],
            gender: "female",
            birthDate: "1973-02-15",
          },
        },
        {
          resource: {
            resourceType: "Condition",
            code: { text: "Essential hypertension" },
            onsetDateTime: "2020-01-02",
          },
        },
        { resource: { resourceType: "AllergyIntolerance", code: { text: "Peanuts" } } },
        {
          resource: {
            resourceType: "MedicationRequest",
            status: "active",
            medicationReference: { reference: "Medication/e4a3", display },
            authoredOn: "2021-06-01",
          },
        },
        {
          resource: {
            resourceType: "MedicationRequest",
            status: "completed",
            medicationReference: { display: "lisinopril 10 MG PO TABS" },
            authoredOn: "2020-01-01",
          },
        },
      ],
    });
    const calls: { url: string; method: string; body: string }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = String(init?.body ?? "");
      calls.push({ url, method, body });
      const path = new URL(url).pathname.replace(/^\/apis\/default/, "");
      if (path.endsWith("/token"))
        return new Response(JSON.stringify({ access_token: "tok", expires_in: 60 }));
      if (path === "/api/patient" && method === "GET")
        return new Response(JSON.stringify({ data: [] }));
      if (path === "/api/patient" && method === "POST")
        return new Response(JSON.stringify({ data: { pid: 4, uuid: "pu-4" } }), { status: 201 });
      if (method === "GET" && /\/(medical_problem|allergy|medication)$/.test(path))
        return new Response("null", {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      if (method === "POST")
        return new Response(JSON.stringify({ data: { eid: 2 } }), { status: 201 });
      return new Response("null", { status: 404 });
    }) as unknown as typeof fetch;
    const delivery = await deliverOpenEmr(target, text, { fetchFn });
    expect(delivery.error).toBeNull();
    const meds = calls.filter((c) => c.method === "POST" && c.url.endsWith("/medication"));
    expect(meds).toHaveLength(2);
    expect(JSON.parse(meds[0]!.body).title).toBe(display);
    expect(JSON.parse(meds[1]!.body)).toMatchObject({
      title: "lisinopril 10 MG PO TABS",
      enddate: "2026-03-15 00:00:00",
    });
    const note = calls.find((c) => c.url.endsWith("/soap_note"));
    expect(JSON.parse(note!.body).plan).toContain("lisinopril 10 MG PO TABS");

    clearTokenCache();
    const failed = await deliverOpenEmr(target, text, {
      fetchFn: (async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const path = new URL(url).pathname.replace(/^\/apis\/default/, "");
        if (path.endsWith("/token"))
          return new Response(JSON.stringify({ access_token: "tok", expires_in: 60 }));
        if (path === "/api/patient" && method === "GET")
          return new Response(JSON.stringify({ data: [] }));
        if (path === "/api/patient" && method === "POST")
          return new Response(JSON.stringify({ data: { pid: 4, uuid: "pu-4" } }), { status: 201 });
        if (method === "GET" && path.endsWith("/medication"))
          return new Response(JSON.stringify({ error: "unavailable" }), { status: 500 });
        if (method === "GET") return new Response(JSON.stringify({ data: [] }));
        if (method === "POST")
          return new Response(JSON.stringify({ data: { eid: 2 } }), { status: 201 });
        return new Response("null", { status: 404 });
      }) as unknown as typeof fetch,
    });
    expect(failed.outcomes?.filter((o) => o.api === "medication")).toEqual([
      expect.objectContaining({ result: "failed", httpStatus: 500 }),
      expect.objectContaining({ result: "failed", httpStatus: 500 }),
    ]);
  });
});
