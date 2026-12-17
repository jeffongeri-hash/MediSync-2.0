import { describe, expect, it } from "vitest";
import type { TransferTarget } from "@/export/deliver";
import {
  cleanConditionName,
  deliverOpenMrs,
  OPENMRS_FALLBACK,
  openMrsInstant,
  parseMedLabel,
  sameMed,
} from "@/export/openmrs";

const SECRET = "s3cret-openmrs";
const NOTE = "Clinic progress text";
const LOOKUP_LOCATION = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const LOOKUP_PROVIDER = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const LOOKUP_VISIT = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const LOOKUP_SOURCE = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const LOOKUP_MILD = "ABCDEF0123456789ABCDEF0123456789ABCD";

const target: TransferTarget = {
  name: "openmrs",
  label: "OpenMRS",
  url: "http://localhost:8400/openmrs",
  profile: "us-core",
  kind: "openmrs",
  auth: { grant: "basic", username: "admin", password: SECRET },
};

const bundle = JSON.stringify({
  resourceType: "Bundle",
  type: "transaction",
  timestamp: "2026-03-15T18:04:05Z",
  entry: [
    {
      resource: {
        resourceType: "Patient",
        name: [{ use: "official", family: "Haley279", given: ["Arline53"] }],
        gender: "female",
        birthDate: "1973-02-15",
        identifier: [{ value: "MR-999" }],
      },
    },
    {
      resource: {
        resourceType: "Condition",
        clinicalStatus: {
          coding: [
            { system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" },
          ],
        },
        code: {
          text: "Essential hypertension",
          coding: [
            {
              system: "http://snomed.info/sct",
              code: "59621000",
              display: "Essential hypertension",
            },
          ],
        },
        onsetDateTime: "2020-01-02",
      },
    },
    {
      resource: {
        resourceType: "Condition",
        code: { text: "Seasonal allergies" },
      },
    },
    {
      resource: {
        resourceType: "AllergyIntolerance",
        code: { text: "Peanuts" },
        category: ["food"],
        reaction: [{ severity: "mild", manifestation: [{ text: "Hives" }] }],
      },
    },
    {
      resource: {
        resourceType: "MedicationRequest",
        medicationCodeableConcept: { text: "Aspirin" },
        dosageInstruction: [{ text: "81 mg daily" }],
        status: "active",
      },
    },
    {
      resource: {
        resourceType: "MedicationRequest",
        medicationCodeableConcept: { text: "NoSuchDrug" },
        status: "active",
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
  ],
});

type Call = { url: string; method: string; body: string; auth: string; type: string };

function memoryOpenMrs(
  lookup: boolean,
  drugs?: Record<string, { uuid: string; display: string }[]>,
  names?: Record<string, { uuid: string; display: string; conceptClass: string }[]>,
) {
  const calls: Call[] = [];
  const patients: { id: string; family: string; given: string; birthDate: string }[] = [];
  const conditions: Record<string, unknown>[] = [];
  const allergies: { nonCodedAllergen: string }[] = [];
  const orders: { uuid: string; display: string }[] = [];
  const terms: { uuid: string; code: string }[] = [];
  const made: { uuid: string; code?: string }[] = [];
  const json = (status: number, body: unknown, type = "application/json") =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": type } });
  const rows = (results: unknown[]) => json(200, { results });
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = String(init?.body ?? "");
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method,
      body,
      auth: headers.get("authorization") ?? "",
      type: headers.get("content-type") ?? "",
    });
    const u = new URL(url);
    const path = u.pathname.replace(/^\/openmrs/, "");
    if (path.startsWith("/ws/rest/v1/location"))
      return rows(lookup ? [{ uuid: LOOKUP_LOCATION, display: "Outpatient Clinic" }] : []);
    if (path.startsWith("/ws/rest/v1/visittype"))
      return rows(lookup ? [{ uuid: LOOKUP_VISIT, name: "Facility Visit" }] : []);
    if (path.startsWith("/ws/rest/v1/encountertype")) return rows([]);
    if (path.startsWith("/ws/rest/v1/provider"))
      return rows(lookup ? [{ uuid: LOOKUP_PROVIDER, display: "Super User" }] : []);
    if (path.startsWith("/ws/rest/v1/encounterrole")) return rows([]);
    if (path.startsWith("/ws/rest/v1/idgen/identifiersource") && method === "GET")
      return rows(lookup ? [{ uuid: LOOKUP_SOURCE, name: "OpenMRS ID Generator" }] : []);
    if (path.includes("/identifier") && method === "POST")
      return json(201, { identifier: "10001H" });
    if (path.startsWith("/ws/rest/v1/patientidentifiertype")) return rows([]);
    if (path.startsWith("/ws/rest/v1/caresetting")) return rows([]);
    if (path === "/ws/rest/v1/conceptsource")
      return rows([{ uuid: "source-snomed", name: "SNOMED CT", display: "SNOMED CT" }]);
    if (path === "/ws/rest/v1/conceptdatatype")
      return rows([{ uuid: "datatype-na", name: "N/A", display: "N/A" }]);
    if (path === "/ws/rest/v1/conceptclass")
      return rows([{ uuid: "class-dx", name: "Diagnosis", display: "Diagnosis" }]);
    if (path === "/ws/rest/v1/conceptmaptype")
      return rows([{ uuid: "map-same", name: "SAME-AS", display: "SAME-AS" }]);
    if (path === "/ws/rest/v1/conceptreferenceterm" && method === "GET") return rows(terms);
    if (path === "/ws/rest/v1/conceptreferenceterm" && method === "POST") {
      const parsed = JSON.parse(body) as { code: string };
      const uuid = `term-${terms.length + 1}`;
      terms.push({ uuid, code: parsed.code });
      return json(201, { uuid });
    }
    if (path === "/ws/rest/v1/concept" && method === "POST") {
      const parsed = JSON.parse(body) as {
        mappings?: { conceptReferenceTerm: string }[];
      };
      const uuid = `concept-new-${made.length + 1}`;
      const termId = parsed.mappings?.[0]?.conceptReferenceTerm;
      const term = terms.find((t) => t.uuid === termId);
      made.push({ uuid, ...(term ? { code: term.code } : {}) });
      return json(201, { uuid });
    }
    if (path === "/ws/rest/v1/concept" && method === "GET") {
      const code = u.searchParams.get("code");
      const source = u.searchParams.get("source") ?? "";
      const created = code ? made.find((c) => c.code === code) : undefined;
      if (created) return rows([{ uuid: created.uuid, display: "Created" }]);
      if (code === "59621000" && /snomed/i.test(source))
        return rows([{ uuid: "concept-htn", display: "Essential hypertension" }]);
      const q = (u.searchParams.get("q") ?? "").toLowerCase();
      if (q && names?.[q])
        return rows(
          names[q].map((hit) => ({
            uuid: hit.uuid,
            display: hit.display,
            conceptClass: { display: hit.conceptClass },
          })),
        );
      return rows([]);
    }
    if (path.startsWith("/ws/rest/v1/systemsetting"))
      return rows(
        lookup ? [{ property: "allergy.concept.severity.mild", value: LOOKUP_MILD }] : [],
      );
    if (path === "/ws/fhir2/R4/Patient" && method === "GET") {
      return json(
        200,
        {
          resourceType: "Bundle",
          type: "searchset",
          entry: patients.map((p) => ({
            resource: {
              resourceType: "Patient",
              id: p.id,
              birthDate: p.birthDate,
              name: [{ family: p.family, given: [p.given] }],
            },
          })),
        },
        "application/fhir+json",
      );
    }
    if (path === "/ws/fhir2/R4/Patient" && method === "POST") {
      const parsed = JSON.parse(body) as {
        name: { family: string; given: string[] }[];
        birthDate: string;
      };
      patients.push({
        id: "pt-1",
        family: parsed.name[0]!.family,
        given: parsed.name[0]!.given[0]!,
        birthDate: parsed.birthDate,
      });
      return json(201, { resourceType: "Patient", id: "pt-1" }, "application/fhir+json");
    }
    if (path.startsWith("/ws/rest/v1/condition") && method === "GET") return rows(conditions);
    if (path === "/ws/rest/v1/condition" && method === "POST") {
      const parsed = JSON.parse(body) as {
        condition: { nonCoded?: string; coded?: string };
        clinicalStatus?: string;
        verificationStatus?: string;
        onsetDate?: string;
        endDate?: string;
      };
      const uuid = `cond-${conditions.length + 1}`;
      const nonCoded = parsed.condition.nonCoded;
      const coded = parsed.condition.coded;
      conditions.push({
        uuid,
        display: nonCoded ?? "Essential hypertension",
        condition: nonCoded
          ? { nonCoded }
          : { coded: { uuid: coded, display: "Essential hypertension" } },
        clinicalStatus: parsed.clinicalStatus,
        verificationStatus: parsed.verificationStatus,
        onsetDate: parsed.onsetDate,
        ...(parsed.endDate ? { endDate: parsed.endDate } : {}),
      });
      return json(201, { uuid });
    }
    if (/\/patient\/[^/]+\/allergy$/.test(path) && method === "GET")
      return rows(allergies.map((a) => ({ allergen: { nonCodedAllergen: a.nonCodedAllergen } })));
    if (/\/patient\/[^/]+\/allergy$/.test(path) && method === "POST") {
      const parsed = JSON.parse(body) as { allergen: { nonCodedAllergen: string } };
      allergies.push({ nonCodedAllergen: parsed.allergen.nonCodedAllergen });
      return json(201, { uuid: "al-1" });
    }
    if (path.startsWith("/ws/rest/v1/drug")) {
      const q = (u.searchParams.get("q") ?? "").toLowerCase();
      if (drugs) return rows(drugs[q] ?? []);
      return rows(q === "aspirin" ? [{ uuid: "drug-asp", display: "Aspirin" }] : []);
    }
    if (path.startsWith("/ws/rest/v1/order") && method === "GET")
      return rows(
        orders.map((o) => ({ uuid: o.uuid, drug: { uuid: o.uuid, display: o.display } })),
      );
    if (path === "/ws/rest/v1/order" && method === "POST") {
      const parsed = JSON.parse(body) as { drug: string };
      orders.push({ uuid: parsed.drug, display: "Aspirin" });
      return json(201, { uuid: "ord-1" });
    }
    if (path === "/ws/rest/v1/visit" && method === "POST") return json(201, { uuid: "vis-1" });
    if (path === "/ws/rest/v1/encounter" && method === "POST") return json(201, { uuid: "enc-1" });
    return json(404, { error: { message: "missing" } });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

const bodies = (calls: Call[], path: string) =>
  calls
    .filter(
      (c) => c.method === "POST" && new URL(c.url).pathname.replace(/^\/openmrs/, "") === path,
    )
    .map((c) => JSON.parse(c.body));

describe("OpenMRS delivery", () => {
  it("uses 36-character reference-application fallbacks", () => {
    for (const [name, value] of Object.entries(OPENMRS_FALLBACK))
      expect(value, name).toHaveLength(36);
    expect(openMrsInstant("2026-03-15T18:04:05Z", "2026-01-01")).toBe(
      "2026-03-15T18:04:05.000+0000",
    );
    expect(openMrsInstant(undefined, "2026-03-15")).toBe("2026-03-15T00:00:00.000+0000");
  });

  it("looks up reference data, writes the chart, and notes an unmatched medication", async () => {
    const mock = memoryOpenMrs(true);
    const header = `Basic ${Buffer.from(`admin:${SECRET}`).toString("base64")}`;
    const first = await deliverOpenMrs(target, bundle, { fetchFn: mock.fetchFn });
    expect(first.error).toBeNull();
    expect(first.targetPatientId).toBe("pt-1");
    expect(mock.calls.every((c) => c.auth === header)).toBe(true);
    expect(mock.calls.every((c) => !c.url.includes(SECRET))).toBe(true);
    const patientPosts = bodies(mock.calls, "/ws/fhir2/R4/Patient");
    expect(patientPosts).toHaveLength(1);
    expect(patientPosts[0].identifier).toHaveLength(1);
    expect(patientPosts[0].identifier[0].value).toBe("10001H");
    expect(JSON.stringify(patientPosts[0])).not.toContain("MR-999");
    expect(patientPosts[0].identifier[0].extension[0].valueReference.reference).toBe(
      `Location/${LOOKUP_LOCATION}`,
    );
    expect(
      mock.calls.some(
        (c) =>
          c.method === "POST" &&
          c.url.includes(`/idgen/identifiersource/${LOOKUP_SOURCE}/identifier`),
      ),
    ).toBe(true);
    expect(patientPosts[0].name).toEqual([
      { use: "official", family: "Haley279", given: ["Arline53"] },
    ]);
    const conditions = bodies(mock.calls, "/ws/rest/v1/condition");
    expect(conditions[0]).toMatchObject({
      patient: "pt-1",
      condition: { coded: "concept-htn" },
      clinicalStatus: "ACTIVE",
      verificationStatus: "CONFIRMED",
      onsetDate: "2020-01-02",
    });
    expect(conditions[1]).toMatchObject({
      patient: "pt-1",
      condition: { nonCoded: "Seasonal allergies" },
      clinicalStatus: "ACTIVE",
      onsetDate: "2026-03-15",
    });
    expect(conditions[1].condition.coded).toBeUndefined();
    const [allergy] = bodies(mock.calls, "/ws/rest/v1/patient/pt-1/allergy");
    expect(allergy.allergen).toMatchObject({
      allergenType: "FOOD",
      nonCodedAllergen: "Peanuts",
      codedAllergen: { uuid: OPENMRS_FALLBACK.otherAllergen },
    });
    expect(allergy.severity.uuid).toBe(LOOKUP_MILD);
    expect(allergy.reactions[0].reactionNonCoded).toBe("Hives");
    const [visit] = bodies(mock.calls, "/ws/rest/v1/visit");
    expect(visit).toMatchObject({
      patient: "pt-1",
      visitType: LOOKUP_VISIT,
      location: LOOKUP_LOCATION,
      startDatetime: "2026-03-15T18:04:05.000+0000",
    });
    const [encounter] = bodies(mock.calls, "/ws/rest/v1/encounter");
    expect(encounter.encounterProviders).toEqual([
      { provider: LOOKUP_PROVIDER, encounterRole: OPENMRS_FALLBACK.encounterRole },
    ]);
    expect(encounter.obs[0].value).toContain("synthea");
    expect(encounter.obs[0].value).toContain("NoSuchDrug");
    expect(encounter.obs[0].value).toContain("Documents: 1 Progress note");
    expect(encounter.obs[0].value).toContain("1 allergy");
    expect(encounter.encounterType).toBe(OPENMRS_FALLBACK.encounterType);
    const [order] = bodies(mock.calls, "/ws/rest/v1/order");
    expect(order).toMatchObject({
      type: "drugorder",
      drug: "drug-asp",
      encounter: "enc-1",
      orderer: LOOKUP_PROVIDER,
      dosingInstructions: "81 mg daily",
      quantity: 30,
      quantityUnits: OPENMRS_FALLBACK.tablet,
      careSetting: OPENMRS_FALLBACK.careSetting,
    });
    expect(first.outcomes?.find((o) => o.result === "noted, not ordered")?.resourceType).toBe(
      "MedicationRequest",
    );
    expect(first.created.MedicationRequest).toBe(1);
    const report = JSON.stringify(first);
    expect(report).not.toContain(SECRET);
    expect(report).not.toContain("Haley279");
    expect(report).not.toContain(NOTE);
    expect(report).not.toContain("NoSuchDrug");

    const second = await deliverOpenMrs(target, bundle, { fetchFn: mock.fetchFn });
    expect(second.error).toBeNull();
    expect(second.outcomes?.find((o) => o.api === "Patient")?.result).toBe("skipped-duplicate");
    expect(
      second.outcomes?.filter((o) => o.api === "Condition" && o.result === "skipped-duplicate"),
    ).toHaveLength(2);
    expect(second.outcomes?.find((o) => o.api === "allergy")?.result).toBe("skipped-duplicate");
    expect(
      second.outcomes?.find((o) => o.result === "skipped-duplicate" && o.api === "order"),
    ).toBeTruthy();
    expect(second.outcomes?.filter((o) => o.result === "noted, not ordered")).toHaveLength(1);
    expect(bodies(mock.calls, "/ws/fhir2/R4/Patient")).toHaveLength(1);
    expect(bodies(mock.calls, "/ws/rest/v1/condition")).toHaveLength(2);
    expect(bodies(mock.calls, "/ws/rest/v1/order")).toHaveLength(1);
    expect(bodies(mock.calls, "/ws/rest/v1/visit")).toHaveLength(2);
  });

  it("falls back to the reference-application ids when lookups are empty", async () => {
    const mock = memoryOpenMrs(false);
    const delivery = await deliverOpenMrs(target, bundle, { fetchFn: mock.fetchFn });
    expect(delivery.error).toBeNull();
    const [patient] = bodies(mock.calls, "/ws/fhir2/R4/Patient");
    expect(patient.identifier[0].extension[0].valueReference.reference).toBe(
      `Location/${OPENMRS_FALLBACK.location}`,
    );
    expect(mock.calls.some((c) => c.url.includes(OPENMRS_FALLBACK.idSource))).toBe(true);
    const [allergy] = bodies(mock.calls, "/ws/rest/v1/patient/pt-1/allergy");
    expect(allergy.severity.uuid).toBe(OPENMRS_FALLBACK.mild);
  });

  it("matches an Epic title on generic and strength and does not order a stopped medication", async () => {
    const epic = "levothyroxine (SYNTHROID) 75 MCG PO TABS";
    const parsed = parseMedLabel(epic);
    expect(parsed).toEqual({ generic: "levothyroxine", amount: "75", unit: "mcg" });
    expect(parseMedLabel("Levothyroxine 75 micrograms")).toEqual(parsed);
    expect(
      parsed &&
        parseMedLabel("Levothyroxine 50 micrograms") &&
        sameMed(parsed, parseMedLabel("Levothyroxine 50 micrograms")!),
    ).toBe(false);
    const stoppedTitle = "famotidine (PEPCID) 20 MG PO TABS";
    const unmatched = "metformin (GLUCOPHAGE) 500 MG PO TABS";
    const text = JSON.stringify({
      resourceType: "Bundle",
      type: "transaction",
      timestamp: "2026-03-15T18:04:05Z",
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
            resourceType: "MedicationRequest",
            status: "active",
            medicationReference: { reference: "Medication/e1", display: epic },
          },
        },
        {
          resource: {
            resourceType: "MedicationRequest",
            status: "stopped",
            medicationReference: { reference: "Medication/e2", display: stoppedTitle },
          },
        },
        {
          resource: {
            resourceType: "MedicationRequest",
            status: "active",
            medicationReference: { reference: "Medication/e3", display: unmatched },
          },
        },
        {
          resource: {
            resourceType: "Condition",
            clinicalStatus: {
              coding: [
                {
                  system: "http://terminology.hl7.org/CodeSystem/condition-clinical",
                  code: "resolved",
                },
              ],
            },
            verificationStatus: {
              coding: [
                {
                  system: "http://terminology.hl7.org/CodeSystem/condition-ver-status",
                  code: "provisional",
                },
              ],
            },
            code: {
              text: "Acute bronchitis",
              coding: [
                { system: "http://snomed.info/sct", code: "32398004", display: "Bronchitis" },
              ],
            },
            onsetDateTime: "2019-03-01",
            abatementDateTime: "2024-05-01",
          },
        },
        {
          resource: {
            resourceType: "Condition",
            code: {
              text: "Essential hypertension",
              coding: [{ system: "http://snomed.info/sct", code: "59621000" }],
            },
          },
        },
      ],
    });
    const mock = memoryOpenMrs(false, {
      levothyroxine: [
        { uuid: "drug-50", display: "Levothyroxine 50 micrograms" },
        { uuid: "drug-75", display: "Levothyroxine 75 micrograms" },
      ],
      metformin: [{ uuid: "drug-met", display: "Lisinopril 10 mg" }],
    });
    const delivery = await deliverOpenMrs(target, text, { fetchFn: mock.fetchFn });
    expect(delivery.error).toBeNull();
    const queries = mock.calls
      .filter((c) => c.url.includes("/drug?"))
      .map((c) => new URL(c.url).searchParams.get("q"));
    expect(queries).toContain("levothyroxine");
    expect(queries).toContain("metformin");
    expect(queries).not.toContain("famotidine");
    const orders = bodies(mock.calls, "/ws/rest/v1/order");
    expect(orders).toEqual([expect.objectContaining({ drug: "drug-75" })]);
    expect(delivery.outcomes?.find((o) => o.result === "skipped-inactive")).toBeTruthy();
    expect(delivery.outcomes?.filter((o) => o.result === "noted, not ordered")).toHaveLength(1);
    const note = bodies(mock.calls, "/ws/rest/v1/encounter")[0].obs[0].value as string;
    expect(note).toContain(stoppedTitle);
    expect(note).toContain(unmatched);
    expect(JSON.stringify(delivery)).not.toContain(epic);
    const posted = bodies(mock.calls, "/ws/rest/v1/condition");
    expect(posted.find((c) => c.condition.nonCoded === "Acute bronchitis")).toMatchObject({
      condition: { nonCoded: "Acute bronchitis" },
      clinicalStatus: "INACTIVE",
      verificationStatus: "PROVISIONAL",
      onsetDate: "2019-03-01",
      endDate: "2024-05-01",
    });
    expect(posted.find((c) => c.condition.coded === "concept-htn").condition).toEqual({
      coded: "concept-htn",
    });
    expect(
      mock.calls.some(
        (c) => c.url.includes("source=SNOMED+CT") || c.url.includes("source=SNOMED%20CT"),
      ),
    ).toBe(true);
    const again = await deliverOpenMrs(target, text, { fetchFn: mock.fetchFn });
    expect(
      again.outcomes?.filter((o) => o.api === "Condition" && o.result === "skipped-duplicate"),
    ).toHaveLength(2);
    expect(bodies(mock.calls, "/ws/rest/v1/condition")).toHaveLength(2);
  });

  it("codes a condition from a cleaned name and can mint a concept when asked", async () => {
    expect(cleanConditionName("Anaemia (finding)")).toBe("Anaemia");
    expect(cleanConditionName("Viral syndrome (disorder) (CMS/HCC)")).toBe("Viral syndrome");
    const named = JSON.stringify({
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
            code: {
              text: "Anaemia (finding)",
              coding: [{ system: "http://snomed.info/sct", code: "271737000" }],
            },
          },
        },
      ],
    });
    const byName = memoryOpenMrs(false, undefined, {
      anaemia: [
        { uuid: "drug-anaemia", display: "Anaemia", conceptClass: "Drug" },
        { uuid: "concept-anaemia", display: "Anaemia (finding)", conceptClass: "Finding" },
      ],
    });
    const namedDelivery = await deliverOpenMrs(target, named, { fetchFn: byName.fetchFn });
    expect(namedDelivery.error).toBeNull();
    expect(bodies(byName.calls, "/ws/rest/v1/condition")[0].condition).toEqual({
      coded: "concept-anaemia",
    });
    expect(bodies(byName.calls, "/ws/rest/v1/concept")).toHaveLength(0);

    const minted = JSON.stringify({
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
            code: {
              text: "Rare cough (disorder)",
              coding: [{ system: "http://snomed.info/sct", code: "49727002" }],
            },
          },
        },
      ],
    });
    const creating = memoryOpenMrs(false);
    const first = await deliverOpenMrs({ ...target, createConcepts: true }, minted, {
      fetchFn: creating.fetchFn,
    });
    expect(first.outcomes?.find((o) => o.note === "concept created")).toBeTruthy();
    const concept = bodies(creating.calls, "/ws/rest/v1/concept")[0];
    expect(concept.names[0]).toMatchObject({ name: "Rare cough", locale: "en" });
    expect(concept.datatype).toBe("datatype-na");
    expect(concept.conceptClass).toBe("class-dx");
    expect(concept.mappings[0].conceptMapType).toBe("map-same");
    expect(bodies(creating.calls, "/ws/rest/v1/condition")[0].condition.coded).toBe(
      "concept-new-1",
    );
    const hidden = await deliverOpenMrs(target, minted, { fetchFn: memoryOpenMrs(false).fetchFn });
    expect(
      hidden.outcomes?.find((o) => o.note === "created (non-coded; hidden in O3 chart)"),
    ).toBeTruthy();
    const second = await deliverOpenMrs({ ...target, createConcepts: true }, minted, {
      fetchFn: creating.fetchFn,
    });
    expect(second.outcomes?.find((o) => o.api === "Condition")?.result).toBe("skipped-duplicate");
    expect(bodies(creating.calls, "/ws/rest/v1/concept")).toHaveLength(1);
  });
});
