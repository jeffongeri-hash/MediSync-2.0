import { describe, expect, it } from "vitest";
import { demoIdentity } from "@/security/access";
import { demoBlocksOutsideHost } from "@/security/demo";

const demo = { NODE_ENV: "production", DEMO_MODE: "1" };

describe("public demo limits", () => {
  it("signs a visitor in as the demo provider unless they chose viewer", () => {
    expect(demoIdentity(undefined)).toEqual({ actor: "demo:provider", role: "PROVIDER" });
    expect(demoIdentity("provider")).toEqual({ actor: "demo:provider", role: "PROVIDER" });
    expect(demoIdentity("viewer")).toEqual({ actor: "demo:viewer", role: "VIEWER" });
  });

  it("blocks outside hosts in demo mode and leaves loopback and a closed demo alone", () => {
    expect(demoBlocksOutsideHost("https://fhir.epic.com/api/FHIR/R4", demo)).toBe(true);
    expect(demoBlocksOutsideHost("http://127.0.0.1:4020/fhir", demo)).toBe(false);
    expect(demoBlocksOutsideHost("https://fhir.epic.com/api", { NODE_ENV: "production", DEMO_MODE: "0" })).toBe(
      false,
    );
  });
});
