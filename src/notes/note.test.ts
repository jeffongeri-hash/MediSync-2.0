import { describe, expect, it } from "vitest";
import { buildOutsideNote, headingLine } from "@/notes/note";

const at = new Date("2026-12-13T18:04:00.000Z");

describe("outside note", () => {
  it("keeps the extraction verbatim and adds a section break only for a heading that is present", () => {
    const source = [
      "Synthetic outside clinic note",
      "Chief Complaint",
      "Cough for three days.",
      "Assessment",
      "Synthetic upper respiratory illness.",
    ].join("\n");
    const note = buildOutsideNote({ filename: "clinic-note.pdf", uploadedAt: at, text: source });
    expect(note.sections).toEqual(["Chief Complaint", "Assessment"]);
    expect(
      note.text.startsWith("Outside record\nSource: clinic-note.pdf\nUploaded: 2026-12-13\n"),
    ).toBe(true);
    expect(note.text).toContain("Cough for three days.");
    expect(note.text).toContain("Synthetic upper respiratory illness.");
    expect(note.text).not.toMatch(/^Plan$/m);
    expect(headingLine("Plan: ")).toBe("Plan");
    expect(headingLine("Cough for three days.")).toBeNull();
    expect(headingLine("The patient reports a cough.")).toBeNull();
  });

  it("does not invent a heading when the source has none", () => {
    const note = buildOutsideNote({
      filename: "scan.pdf",
      uploadedAt: at,
      text: "Cough for three days.",
    });
    expect(note.sections).toEqual([]);
    expect(note.text).toContain("Cough for three days.");
    expect(note.text).not.toMatch(/Chief Complaint/);
  });
});
