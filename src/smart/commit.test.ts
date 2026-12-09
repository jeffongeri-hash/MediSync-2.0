import { describe, expect, it } from "vitest";
import { postAcceptedWrites } from "@/smart/commit";

const entry = {
  request: { method: "POST" as const, url: "Condition" },
  resource: { resourceType: "Condition", subject: { reference: "Patient/p1" } },
};

describe("commit accepted lines", () => {
  it("queues every line when the launch has no write token", async () => {
    expect(
      await postAcceptedWrites({ iss: "http://127.0.0.1:9/fhir", token: null, entries: [entry] }),
    ).toEqual({ sent: 0, queued: 1 });
  });

  it("sends a write the server accepts and queues one it refuses", async () => {
    const fetchFn = (async (url: string) =>
      new Response(null, { status: String(url).endsWith("/Condition") ? 201 : 404 })) as unknown as typeof fetch;
    const result = await postAcceptedWrites({
      iss: "https://fhir.epic.com/api/FHIR/R4",
      token: "tok",
      entries: [entry, { ...entry, request: { method: "POST", url: "Immunization" } }],
      fetchFn,
      resolve: async () => ["93.184.216.34"],
    });
    expect(result).toEqual({ sent: 1, queued: 1 });
  });
});
