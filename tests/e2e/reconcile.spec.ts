import { expect, test } from "@playwright/test";

// Synthea seed 3 patient with allergies and Medication references (source Patient.id c4a5ef89-...).
const PATIENT = "Gonzalo Hermiston";

test("run a reconciliation, review the cited summary, accept a line and save an edited copy", async ({
  page,
}) => {
  await page.goto("/reconcile");
  const row = page.getByRole("row", { name: new RegExp(PATIENT) });
  await row.getByRole("button", { name: /^Run/ }).click();

  await expect(page.getByRole("heading", { level: 1, name: PATIENT })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Summary" })).toBeVisible();
  // Without an API key the summary is rule-built, and says so.
  await expect(page.getByText(/Rule-built summary|Claude/).first()).toBeVisible();
  for (const name of ["Problems", "Medications", "Allergies", "Immunizations", "Notes and documents"])
    await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
  const firstCite = page.locator(".claim .cite").first();
  await expect(firstCite).toHaveText(/^[CI]\d+$/);

  const allergies = page.locator("section", {
    has: page.getByRole("heading", { name: "Allergies" }),
  });
  const line = allergies.locator("tbody tr").first();
  await expect(line).toContainText(/adds|Duplicate|Conflicting|New|Discontinued/);
  await line.getByRole("button", { name: "Accept" }).click();
  await expect(allergies.locator("tbody tr").first()).toContainText("Accepted by demo:provider", {
    timeout: 20_000,
  });

  await allergies.locator("tbody tr").first().getByRole("link", { name: "Edit" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Edit: / })).toBeVisible();
  const editor = page.locator("textarea#edited");
  await expect(page.locator(".au-editor")).toHaveAttribute("data-valid", "true");
  await editor.fill("{ not json");
  await expect(page.locator(".au-editor")).toHaveAttribute("data-valid", "false");
  await page.getByRole("button", { name: "Save edited copy" }).click();
  await expect(page.locator(".notice")).toHaveText("The edited copy is not valid JSON.", {
    timeout: 20_000,
  });

  await page.goto(page.url().split("?")[0]!);
  await expect(page.locator(".au-editor")).toHaveAttribute("data-valid", "true");
  const draft = await editor.inputValue();
  const resource = JSON.parse(draft);
  resource.note = [{ text: "Confirmed with patient" }];
  await editor.fill(JSON.stringify(resource));
  await expect(page.locator(".au-editor")).toHaveAttribute("data-valid", "true");
  await page.getByLabel("Note (optional)").fill("e2e edit");
  await page.getByRole("button", { name: "Save edited copy" }).click();
  await expect(page.getByRole("heading", { level: 1, name: PATIENT })).toBeVisible({
    timeout: 20_000,
  });
  await expect(
    page.getByText(/Edited copy saved by demo:provider.*\(e2e edit\)/).first(),
  ).toBeVisible();
});
