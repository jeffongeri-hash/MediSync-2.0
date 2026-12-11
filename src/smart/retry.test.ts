import { describe, expect, it } from "vitest";
import { withFhirRetry } from "@/smart/retry";

describe("FHIR retry", () => {
  it("retries 429 and 503, then returns the success", async () => {
    const waits: number[] = [];
    let n = 0;
    const value = await withFhirRetry(
      async () => {
        n++;
        if (n === 1)
          throw Object.assign(new Error("slow"), { status: 429, headers: { get: () => "0" } });
        if (n === 2) throw Object.assign(new Error("down"), { status: 503 });
        return "ok";
      },
      { pause: async (ms) => void waits.push(ms) },
    );
    expect(value).toBe("ok");
    expect(n).toBe(3);
    expect(waits.length).toBe(2);
  });

  it("retries a 504 once, quickly, and does not retry an abort", async () => {
    const waits: number[] = [];
    let n = 0;
    await expect(
      withFhirRetry(
        async () => {
          n++;
          throw Object.assign(new Error("gateway"), { status: 504 });
        },
        { pause: async (ms) => void waits.push(ms) },
      ),
    ).rejects.toThrow(/gateway/);
    expect(n).toBe(2);
    expect(waits).toEqual([100]);

    let aborts = 0;
    await expect(
      withFhirRetry(
        async () => {
          aborts++;
          const err = new Error("aborted");
          err.name = "AbortError";
          throw err;
        },
        { pause: async (ms) => void waits.push(ms) },
      ),
    ).rejects.toThrow(/aborted/);
    expect(aborts).toBe(1);
    expect(waits).toEqual([100]);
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
