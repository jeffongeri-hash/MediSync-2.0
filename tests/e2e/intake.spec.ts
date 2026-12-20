import { expect, test } from "@playwright/test";

const bundle = JSON.stringify({
  resourceType: "Bundle",
  type: "collection",
  entry: [
    {
      resource: {
        resourceType: "Patient",
        id: "e2e-upload-1",
        name: [{ family: "Uploadtest", given: ["E2E"] }],
      },
    },
  ],
});

test("upload rejects a bad file, stores a bundle, and the review queue can close an item", async ({
  page,
}) => {
  await page.goto("/intake");
  await expect(page.getByRole("heading", { level: 1, name: "Upload a record" })).toBeVisible();
  await page.locator("#file").setInputFiles({
    name: "bad.json",
    mimeType: "application/json",
    buffer: Buffer.from("{"),
  });
  await page.getByRole("button", { name: "Check and store" }).click();
  await expect(page.getByText("The bundle is not valid JSON.")).toBeVisible();

  await page.locator("#file").setInputFiles({
    name: "e2e-chart.json",
    mimeType: "application/fhir+json",
    buffer: Buffer.from(bundle),
  });
  await page.getByRole("button", { name: "Check and store" }).click();
  await expect(page.getByRole("heading", { name: "Stored" })).toBeVisible();
  await expect(page.getByRole("link", { name: "e2e-chart.json" })).toBeVisible();

  await page.locator("#baseUrl").fill("https://fhir.epic.com/api/FHIR/R4");
  await page.getByRole("button", { name: "Pull $export" }).click();
  await expect(page.getByText(/loopback FHIR base URL/)).toBeVisible();

  await page.goto("/review");
  await expect(page.getByRole("heading", { level: 1, name: "Review queue" })).toBeVisible();
  const row = page.locator("tbody tr").first();
  await row.getByRole("button", { name: "Ignore" }).click();
  await expect(page.getByText("Marked closed.")).toBeVisible();
});
