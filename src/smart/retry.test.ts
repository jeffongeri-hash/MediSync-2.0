import { describe, expect, it } from "vitest";
import { withFhirRetry } from "@/smart/retry";

describe("FHIR retry", () => {
  it("retries 429 and 503, then returns the success", async () => {
    const waits: number[] = [];
    let n = 0;
    const value = await withFhirRetry(
      async () => {
        n++;
        if (n === 1) throw Object.assign(new Error("slow"), { status: 429, headers: { get: () => "0" } });
        if (n === 2) throw Object.assign(new Error("down"), { status: 503 });
        return "ok";
      },
      { pause: async (ms) => void waits.push(ms) },
    );
    expect(value).toBe("ok");
    expect(n).toBe(3);
    expect(waits.length).toBe(2);
  });

  it("does not retry a 400", async () => {
    let n = 0;
    await expect(
      withFhirRetry(async () => {
        n++;
        throw Object.assign(new Error("bad"), { status: 400 });
      }),
    ).rejects.toThrow(/bad/);
    expect(n).toBe(1);
  });
});
