import { expect, test, type Page } from "@playwright/test";

// Full launch against the public SMART Health IT sandbox. The CI job sets SANDBOX_CI=1.
// Local `pnpm test:e2e` skips it. DEMO_MODE must be off so a non-loopback iss is allowed.
test.skip(!process.env.SANDBOX_CI, "set SANDBOX_CI=1 to launch against launch.smarthealthit.org");

async function leaveLauncher(page: Page) {
  for (let i = 0; i < 12; i++) {
    if (/localhost:\d+\/smart/.test(page.url())) return;
    if (page.url().includes("provider-login")) {
      await page.getByRole("button", { name: "Login" }).click();
      await page.waitForLoadState("domcontentloaded");
      continue;
    }
    if (page.url().includes("select-patient")) {
      await page.getByRole("cell", { name: "Mr. Geoffrey Abbott" }).click();
      const choose = page.getByRole("button", { name: /select|confirm|authorize|continue|allow/i });
      if (await choose.count()) await choose.first().click();
      else await page.keyboard.press("Enter");
    }
    await page.waitForTimeout(1000);
  }
}

test("SMART Health IT sandbox: launch, reconcile, and commit", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("https://launch.smarthealthit.org/");
  await page.locator("#launch-url").fill("http://localhost:3100/smart/launch");
  const href = await page.getByRole("link", { name: "Launch", exact: true }).getAttribute("href");
  if (!href) throw new Error("SMART launcher did not build a launch URL");
  await page.goto(href);
  await leaveLauncher(page);
  await expect(page).toHaveURL(/localhost:3100\/smart/, { timeout: 60_000 });
  await expect(page.getByRole("complementary", { name: "Launch context" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Read at launch" })).toContainText("ok");
  await page.getByLabel("Outside record", { exact: true }).selectOption({ index: 1 });
  await page.getByRole("button", { name: "Start reconciliation" }).click();
  await expect(page).toHaveURL(/\/reconcile\//);
  const accept = page.getByRole("button", { name: "Accept" }).first();
  if (await accept.count()) await accept.click();
  await page.getByRole("button", { name: "Commit accepted lines" }).click();
  await expect(page.getByText(/Sent \d+ to the EHR|stayed in the export package|Nothing accepted to send/)).toBeVisible();
});
