import { describe, expect, it } from "vitest";
import { smartServers } from "@/smart/config";
import { wellKnownUrl } from "@/smart/presets";

describe("sandbox presets", () => {
  it("fills the Epic issuer and documents the discovery URL", () => {
    const [epic] = smartServers({
      SMART_SERVERS: "epic",
      SMART_EPIC_PRESET: "epic",
      SMART_EPIC_CLIENT_ID: "non-production",
    });
    expect(epic?.iss).toBe("https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4");
    expect(wellKnownUrl(epic!.iss)).toBe(
      "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4/.well-known/smart-configuration",
    );
  });

  it("rejects an unknown preset", () => {
    expect(() =>
      smartServers({ SMART_SERVERS: "epic", SMART_EPIC_PRESET: "nope", SMART_EPIC_CLIENT_ID: "x" }),
    ).toThrow(/PRESET/);
  });
});
