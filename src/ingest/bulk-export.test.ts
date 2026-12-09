import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { assertLoopbackBase, BulkExportError, fetchBulkExport } from "@/ingest/bulk-export";

const patient = JSON.stringify({
  resourceType: "Patient",
  id: "bulk-p",
  name: [{ family: "ZZZbulk" }],
});
const note = "Synthetic bulk note.";
const doc = JSON.stringify({
  resourceType: "DocumentReference",
  id: "bulk-note",
  status: "current",
  type: { coding: [{ system: "http://loinc.org", code: "11506-3" }] },
  category: [
    {
      coding: [
        {
          system: "http://hl7.org/fhir/us/core/CodeSystem/us-core-documentreference-category",
          code: "clinical-note",
        },
      ],
    },
  ],
  subject: { reference: "Patient/bulk-p" },
  content: [
    {
      attachment: {
        contentType: "text/plain",
        data: Buffer.from(note, "utf8").toString("base64"),
      },
    },
  ],
});

describe("bulk export client", () => {
  let server: Server | null = null;
  afterEach(
    () =>
      new Promise<void>((resolve) => {
        if (!server) return resolve();
        server.close(() => resolve());
        server = null;
      }),
  );

  it("refuses a remote, credentialed, or non-http base before any request", () => {
    expect(() => assertLoopbackBase("https://fhir.epic.com/api/FHIR/R4")).toThrow(/loopback/);
    expect(() => assertLoopbackBase("http://169.254.169.254/latest")).toThrow(/loopback/);
    expect(() => assertLoopbackBase("http://10.0.0.8/fhir")).toThrow(/loopback/);
    expect(() => assertLoopbackBase("http://user:pw@127.0.0.1/fhir")).toThrow(/credentials/);
    expect(() => assertLoopbackBase("file:///tmp/fhir")).toThrow(/http/);
  });

  it("kicks off, polls, and downloads NDJSON from a loopback server", async () => {
    let polls = 0;
    server = createServer((req, res) => {
      const url = req.url ?? "";
      if (url.startsWith("/fhir/Patient/$export")) {
        res.writeHead(202, { "content-location": "/fhir/export/1" });
        res.end();
        return;
      }
      if (url === "/fhir/export/1") {
        polls += 1;
        if (polls === 1) {
          res.writeHead(202);
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            output: [
              { type: "Patient", url: "/fhir/export/1/Patient.ndjson" },
              { type: "DocumentReference", url: "/fhir/export/1/DocumentReference.ndjson" },
            ],
          }),
        );
        return;
      }
      if (url.endsWith("Patient.ndjson")) {
        res.end(`${patient}\n`);
        return;
      }
      if (url.endsWith("DocumentReference.ndjson")) {
        res.end(`${doc}\n`);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const files = await fetchBulkExport(`http://127.0.0.1:${port}/fhir`, { pause: async () => {} });
    expect(files.map((f) => f.type)).toEqual(["Patient", "DocumentReference"]);
    expect(files[1]?.body).toContain(Buffer.from(note).toString("base64"));
    expect(polls).toBe(2);
  });

  it("surfaces a manifest error without the file body", async () => {
    server = createServer((req, res) => {
      if ((req.url ?? "").includes("$export")) {
        res.writeHead(202, { "content-location": "/fhir/export/err" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ output: [], error: [{ type: "processing" }] }));
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    await expect(fetchBulkExport(`http://127.0.0.1:${port}/fhir`)).rejects.toThrow(BulkExportError);
    await expect(fetchBulkExport(`http://127.0.0.1:${port}/fhir`)).rejects.toThrow(/processing/);
  });
});
