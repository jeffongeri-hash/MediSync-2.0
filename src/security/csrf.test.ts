import { describe, expect, it } from "vitest";
import { csrfAllows } from "@/security/csrf";

describe("csrf", () => {
  it("allows reads and same-origin writes, and refuses a foreign origin", () => {
    expect(csrfAllows({ method: "GET", origin: "https://evil.example", host: "app.example", fetchSite: null })).toBe(
      true,
    );
    expect(
      csrfAllows({ method: "POST", origin: "https://app.example", host: "app.example", fetchSite: "cross-site" }),
    ).toBe(true);
    expect(
      csrfAllows({ method: "POST", origin: "https://evil.example", host: "app.example", fetchSite: "cross-site" }),
    ).toBe(false);
    expect(csrfAllows({ method: "POST", origin: null, host: "app.example", fetchSite: "same-origin" })).toBe(true);
    expect(csrfAllows({ method: "POST", origin: null, host: "app.example", fetchSite: null })).toBe(true);
  });
});
