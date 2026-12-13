import { describe, expect, it } from "vitest";
import {
  buildFiledNote,
  documentIdFromLocation,
  epicClinicalNote,
  fileClinicalNote,
  oracleClinicalNote,
  practitionerAuthor,
  scopeAllowsDocumentWrite,
  scopeAllowsEncounterRead,
  vendorForIss,
} from "@/smart/document";

const at = new Date("2026-12-13T18:04:05.000Z");
const note =
  "Outside record\nSource: clinic-note.pdf\nUploaded: 2026-12-13\n\nCough for three days.\n";
const pdf = Buffer.from("%PDF-1.4\n%synthetic\n");

describe("clinical note writers", () => {
  it("builds an Epic preliminary text/plain note and an Oracle final PDF", () => {
    const epic = epicClinicalNote({
      patientId: "pat-1",
      encounterId: "enc-1",
      typeCode: "11506-3",
      noteText: note,
      authoredAt: at,
      authorRef: "Practitioner/pr-1",
    });
    expect(epic).toMatchObject({
      resourceType: "DocumentReference",
      status: "current",
      docStatus: "preliminary",
      subject: { reference: "Patient/pat-1" },
      context: { encounter: [{ reference: "Encounter/enc-1" }] },
    });
    const epicContent = epic?.content as { attachment: { contentType: string; data: string } }[];
    expect(epicContent).toHaveLength(1);
    expect(epicContent[0]?.attachment.contentType).toBe("text/plain");
    expect(Buffer.from(epicContent[0]!.attachment.data, "base64").toString("utf8")).toBe(note);
    expect(JSON.stringify(epic)).not.toContain("application/pdf");
    expect(JSON.stringify(epic)).not.toContain("authenticator");

    const oracle = oracleClinicalNote({
      patientId: "pat-1",
      encounterId: "enc-1",
      typeCode: "11488-4",
      pdf,
      title: "clinic-note.pdf",
      authorRef: "Practitioner/pr-9",
      periodEnd: at,
    });
    expect(oracle).toMatchObject({
      docStatus: "final",
      status: "current",
      author: [{ reference: "Practitioner/pr-9" }],
      context: {
        encounter: [{ reference: "Encounter/enc-1" }],
        period: { end: "2026-12-13T18:04:05.000Z" },
      },
    });
    const oracleContent = oracle?.content as {
      attachment: { contentType: string; data: string };
    }[];
    expect(oracleContent).toHaveLength(1);
    expect(oracleContent[0]?.attachment.contentType).toBe("application/pdf");
    expect(Buffer.from(oracleContent[0]!.attachment.data, "base64")).toEqual(pdf);
    const oracleType = oracle?.type as { coding: { system: string }[] };
    expect(oracleType.coding.map((coding) => coding.system)).toEqual(["http://loinc.org"]);
    expect(oracle).not.toHaveProperty("authenticator");
    expect(JSON.stringify(oracle)).not.toContain("codeSet/72");

    expect(
      buildFiledNote({
        vendor: "oracle",
        patientId: "pat-1",
        encounterId: "enc-1",
        typeCode: "11506-3",
        noteText: note,
        pdf,
        title: "clinic-note.pdf",
        authorRef: null,
        at,
      }),
    ).toEqual({ ok: false, reason: "author" });
  });

  it("classifies the server and the granted scopes", () => {
    expect(vendorForIss("https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4")).toBe("epic");
    expect(vendorForIss("https://fhir-ehr-code.cerner.com/r4/tenant")).toBe("oracle");
    expect(vendorForIss("http://127.0.0.1:4010/fhir")).toBe("plain");
    expect(practitionerAuthor("https://fhir.epic.com/api/FHIR/R4/Practitioner/abc")).toBe(
      "Practitioner/abc",
    );
    expect(practitionerAuthor("PractitionerRole/abc")).toBeNull();
    expect(scopeAllowsDocumentWrite("patient/DocumentReference.read")).toBe(false);
    expect(
      scopeAllowsDocumentWrite("patient/DocumentReference.read patient/DocumentReference.write"),
    ).toBe(true);
    expect(scopeAllowsDocumentWrite("user/DocumentReference.crus")).toBe(true);
    expect(scopeAllowsDocumentWrite("user/DocumentReference.write")).toBe(true);
    expect(scopeAllowsEncounterRead("patient/Encounter.read")).toBe(true);
    expect(scopeAllowsEncounterRead("user/Encounter.crus")).toBe(true);
    expect(scopeAllowsEncounterRead("patient/Patient.read")).toBe(false);
    expect(documentIdFromLocation("https://fhir.epic.com/api/FHIR/R4/DocumentReference/n1")).toBe(
      "n1",
    );
    expect(documentIdFromLocation("DocumentReference/n2/_history/1")).toBe("n2");
  });

  it("posts the note and confirms it by reading it back", async () => {
    const iss = "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4";
    const resource = epicClinicalNote({
      patientId: "pat-1",
      encounterId: "enc-1",
      typeCode: "11506-3",
      noteText: note,
      authoredAt: at,
    })!;
    const calls: string[] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      const href = String(url);
      calls.push(`${init?.method ?? "GET"} ${href}`);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as {
          content: { attachment: { contentType: string } }[];
        };
        expect(body.content).toHaveLength(1);
        expect(body.content[0]?.attachment.contentType).toBe("text/plain");
        return new Response(null, {
          status: 201,
          headers: { location: `${iss}/DocumentReference/note-1` },
        });
      }
      return new Response(
        JSON.stringify({
          resourceType: "DocumentReference",
          id: "note-1",
          docStatus: "preliminary",
        }),
        {
          status: 200,
          headers: { "content-type": "application/fhir+json" },
        },
      );
    };
    const filed = await fileClinicalNote({
      iss,
      token: "token-not-logged",
      vendor: "epic",
      resource,
      docStatus: "preliminary",
      patientId: "pat-1",
      typeCode: "11506-3",
      fetchFn,
    });
    expect(filed).toMatchObject({
      ok: true,
      httpStatus: 201,
      createdId: "note-1",
      readStatus: 200,
      readBack: true,
      docStatus: "preliminary",
      outcome: null,
    });
    expect(calls.some((call) => call.startsWith("POST"))).toBe(true);
    expect(calls.some((call) => call.includes("/DocumentReference/note-1"))).toBe(true);

    const failed: typeof fetch = async (_url, init) => {
      if (init?.method === "POST") {
        return new Response(
          JSON.stringify({
            resourceType: "OperationOutcome",
            issue: [
              { severity: "error", code: "invalid", diagnostics: "Encounter is not clinical" },
            ],
          }),
          { status: 400, headers: { "content-type": "application/fhir+json" } },
        );
      }
      return new Response("unused", { status: 500 });
    };
    const rejected = await fileClinicalNote({
      iss,
      token: "token-not-logged",
      vendor: "epic",
      resource,
      docStatus: "preliminary",
      patientId: "pat-1",
      typeCode: "11506-3",
      fetchFn: failed,
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.httpStatus).toBe(400);
    expect(rejected.readBack).toBe(false);
    expect(rejected.outcome).toContain("Encounter is not clinical");
  });
});
