import { describe, expect, it } from "vitest";
import { smartServers } from "@/smart/config";
import { ORACLE_PROVIDER_SCOPES, VERADIGM_PROVIDER_SCOPES, wellKnownUrl } from "@/smart/presets";

describe("sandbox presets", () => {
  it("fills the Epic issuer and documents the discovery URL", () => {
    const [epic] = smartServers({
      SMART_SERVERS: "epic",
      SMART_EPIC_PRESET: "epic",
      SMART_EPIC_CLIENT_ID: "non-production",
    });
    expect(epic?.iss).toBe("https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4");
    expect(epic?.readScopes).toContain("patient/Patient.read");
    expect(epic?.readScopes).not.toContain("user/");
    expect(wellKnownUrl(epic!.iss)).toBe(
      "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4/.well-known/smart-configuration",
    );
  });

  it("uses SMART v2 user scopes for an Oracle preset, unless SMART_ORACLE_SCOPE is set", () => {
    const [oracle] = smartServers({
      SMART_SERVERS: "oracle",
      SMART_ORACLE_PRESET: "oracle-secure",
      SMART_ORACLE_CLIENT_ID: "b5d33362-0acb-4550-b490-a95cdcaaa493",
    });
    expect(oracle?.iss).toContain("fhir-ehr-code.cerner.com");
    expect(oracle?.readScopes).toBe(ORACLE_PROVIDER_SCOPES);
    expect(oracle?.readScopes).not.toContain("patient/");

    const [open] = smartServers({
      SMART_SERVERS: "oracle",
      SMART_ORACLE_PRESET: "oracle-open",
      SMART_ORACLE_CLIENT_ID: "open-client",
    });
    expect(open?.readScopes).toBe(ORACLE_PROVIDER_SCOPES);

    const [replaced] = smartServers({
      SMART_SERVERS: "oracle",
      SMART_ORACLE_PRESET: "oracle-secure",
      SMART_ORACLE_CLIENT_ID: "oracle-client",
      SMART_ORACLE_SCOPE: "user/Patient.crus user/Condition.crus",
    });
    expect(replaced?.readScopes).toBe("user/Patient.crus user/Condition.crus");
  });

  it("fills eClinicalWorks and Veradigm sandbox issuers", () => {
    const [healow] = smartServers({
      SMART_SERVERS: "ecw",
      SMART_ECW_PRESET: "ecw-healow",
      SMART_ECW_CLIENT_ID: "ecw-client",
    });
    expect(healow?.iss).toBe("https://fhir4.healow.com/fhir/r4/JAFJCD");
    expect(healow?.readScopes).toContain("patient/Patient.read");

    const [touchworks] = smartServers({
      SMART_SERVERS: "veradigm",
      SMART_VERADIGM_PRESET: "veradigm-touchworks",
      SMART_VERADIGM_CLIENT_ID: "veradigm-client",
    });
    expect(touchworks?.iss).toContain("tw181unityfhir.intranet.open.allscripts.com");
    expect(touchworks?.readScopes).toBe(VERADIGM_PROVIDER_SCOPES);
    expect(touchworks?.readScopes).not.toContain("patient/");
    expect(wellKnownUrl(touchworks!.iss)).toContain("/.well-known/smart-configuration");
  });

  it("rejects an unknown preset", () => {
    expect(() =>
      smartServers({ SMART_SERVERS: "epic", SMART_EPIC_PRESET: "nope", SMART_EPIC_CLIENT_ID: "x" }),
    ).toThrow(/PRESET/);
  });
});
