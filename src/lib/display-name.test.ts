import { describe, expect, it } from "vitest";
import { formatDisplayName, formatDisplayNamesInText } from "./display-name";

describe("formatDisplayName", () => {
  it("strips Synthea suffixes and drops the middle name", () => {
    expect(formatDisplayName("Gonzalo160 Wilford267 Hermiston71")).toBe("Gonzalo Hermiston");
    expect(formatDisplayName("Edythe31 Margie619 Kassulke119")).toBe("Edythe Kassulke");
    expect(formatDisplayName("Virginia437 Manuela585 Trevi\u00f1o536")).toBe("Virginia Trevi\u00f1o");
  });

  it("keeps two-part names", () => {
    expect(formatDisplayName("Kara173 Hue920 Hahn503")).toBe("Kara Hahn");
    expect(formatDisplayName("Kara173 Hahn503")).toBe("Kara Hahn");
    expect(formatDisplayName("Arline53 Haley279")).toBe("Arline Haley");
  });

  it("leaves names without digits unchanged", () => {
    expect(formatDisplayName("Mary Jane Watson")).toBe("Mary Watson");
    expect(formatDisplayName("Marcus Vance")).toBe("Marcus Vance");
    expect(formatDisplayName("Edythe")).toBe("Edythe");
  });

  it("keeps hyphenated and apostrophe names intact", () => {
    expect(formatDisplayName("Mary-Jane Watson")).toBe("Mary-Jane Watson");
    expect(formatDisplayName("Anne-Marie12 O'Neil3 Smith4")).toBe("Anne-Marie Smith");
    expect(formatDisplayName("Jean-Luc Picard-2")).toBe("Jean-Luc Picard-2");
  });

  it("returns an empty string for empty or null input", () => {
    expect(formatDisplayName(null)).toBe("");
    expect(formatDisplayName(undefined)).toBe("");
    expect(formatDisplayName("")).toBe("");
    expect(formatDisplayName("   ")).toBe("");
  });
});

describe("formatDisplayNamesInText", () => {
  it("formats suffixed names inside sentences", () => {
    expect(formatDisplayNamesInText("No conflicts for Gonzalo160 Wilford267 Hermiston71.")).toBe(
      "No conflicts for Gonzalo Hermiston.",
    );
    expect(formatDisplayNamesInText("did not match Marcus542 Vance and was quarantined")).toBe(
      "did not match Marcus Vance and was quarantined",
    );
    expect(formatDisplayNamesInText("Patient: Holloway, Eleanor812 (DOB 1945-04-12)")).toBe(
      "Patient: Holloway, Eleanor (DOB 1945-04-12)",
    );
  });

  it("formats names inside Synthea file names", () => {
    expect(formatDisplayNamesInText("Arline53_Haley279_122c8884-ce24-e7ea.json")).toBe(
      "Arline_Haley_122c8884-ce24-e7ea.json",
    );
  });

  it("leaves codes, MRNs and unsuffixed text alone", () => {
    const s = "NT-proBNP LOINC 33762-6 COVID19 B12 Type 2 SARS-CoV-2 MRN 2D0715EF Edythe Kassulke";
    expect(formatDisplayNamesInText(s)).toBe(s);
    expect(formatDisplayNamesInText("hospitalInformation1791587102495.json")).toBe(
      "hospitalInformation1791587102495.json",
    );
    expect(formatDisplayNamesInText(null)).toBe("");
  });
});
