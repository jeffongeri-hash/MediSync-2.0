import { describe, expect, it } from "vitest";
import { isOutsideChart, outsideOptionLabel, outsideSourceLabel } from "@/smart/outside";

describe("outside chart picker", () => {
  const launched = "launched-id";

  it("lists Synthea, other EHR launches, and uploads, and skips the launched patient", () => {
    const charts = [
      { id: launched, sourceSystem: "oracle-sandbox", formats: ["FHIR_BUNDLE"] },
      { id: "synthea-1", sourceSystem: "synthea", formats: ["FHIR_BUNDLE", "CCDA"] },
      { id: "epic-1", sourceSystem: "epic-sandbox", formats: ["FHIR_BUNDLE"] },
      { id: "upload-1", sourceSystem: "upload-abcd1234", formats: ["FHIR_NDJSON"] },
      { id: "empty", sourceSystem: "upload-empty", formats: [] as string[] },
    ];
    expect(charts.filter((p) => isOutsideChart(p, launched)).map((p) => p.id)).toEqual([
      "synthea-1",
      "epic-1",
      "upload-1",
    ]);
  });

  it("names the source on the option", () => {
    expect(
      outsideOptionLabel(
        { id: "e", displayName: "Anna Cadence", sourceSystem: "epic-sandbox", formats: ["FHIR_BUNDLE"] },
        false,
      ),
    ).toBe("Anna Cadence (Epic sandbox)");
    expect(
      outsideSourceLabel({ sourceSystem: "oracle-sandbox", formats: ["FHIR_BUNDLE"] }),
    ).toBe("Oracle Health sandbox");
    expect(
      outsideSourceLabel({ sourceSystem: "smart:fhir-open.cerner.com", formats: ["FHIR_BUNDLE"] }),
    ).toBe("Oracle Health sandbox");
    expect(outsideSourceLabel({ sourceSystem: "synthea", formats: ["CCDA"] })).toBe("synthetic C-CDA");
    expect(
      outsideOptionLabel(
        { id: "s", displayName: "Gonzalo", sourceSystem: "synthea", formats: ["CCDA"] },
        true,
      ),
    ).toBe("Gonzalo (synthetic C-CDA, same name and birth date)");
    expect(
      outsideSourceLabel({ sourceSystem: "upload-abc", formats: ["FHIR_BUNDLE"] }),
    ).toBe("uploaded FHIR");
    expect(outsideSourceLabel({ sourceSystem: "upload-abc", formats: ["CCDA"] })).toBe("uploaded C-CDA");
    expect(outsideSourceLabel({ sourceSystem: "smart:127.0.0.1:4011", formats: ["FHIR_BUNDLE"] })).toBe(
      "127.0.0.1:4011",
    );
  });
});
