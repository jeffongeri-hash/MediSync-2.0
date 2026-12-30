import { expect, test } from "@playwright/test";
import { Client } from "pg";

const SPECIALTY_TABS = [
  "Chest Pain · Epic ↔ Cerner",
  "OB/GYN",
  "Pediatrics",
  "Elderly Fall",
] as const;

async function withDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

async function latestAuditId(): Promise<string> {
  return withDb(async (db) => {
    const row = await db.query<{ id: string }>("select coalesce(max(id), 0)::text as id from audit_log");
    return row.rows[0]?.id ?? "0";
  });
}

async function syntheaDemoReadsSince(afterId: string): Promise<number> {
  return withDb(async (db) => {
    const row = await db.query<{ n: string }>(
      `select count(distinct a.patient_id)::text as n
         from audit_log a
         join patients p on p.id = a.patient_id
        where a.id > $1
          and a.action = 'READ'
          and a.source = 'demo'
          and p.source_system = 'synthea'`,
      [afterId],
    );
    return Number(row.rows[0]?.n ?? 0);
  });
}

test("landing page links to the intake demo", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status")).toContainText("Synthetic data only");
  await expect(page.getByRole("button", { name: "Sign in as demo provider" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in as demo viewer" })).toBeVisible();
  await page.getByRole("link", { name: "Open Live Demo" }).first().click();
  await expect(page).toHaveURL(/\/demo$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Run a verified transfer from Epic to Cerner." }),
  ).toBeVisible();
});

test("demo lists the seeded patients and audits the view", async ({ page }) => {
  const before = await latestAuditId();
  await page.goto("/demo");
  await expect(
    page.getByRole("heading", { level: 1, name: "Run a verified transfer from Epic to Cerner." }),
  ).toBeVisible();

  const card = page.locator("h2.snap-patient-name");
  await expect(card).toBeVisible();
  await expect(card).toHaveText(/\S/);
  for (const tab of SPECIALTY_TABS) {
    await page.getByRole("tab", { name: tab }).click();
    await expect(page.locator("h2.snap-patient-name")).toBeVisible();
    await expect(page.locator("h2.snap-patient-name")).toHaveText(/\S/);
  }
  await expect(
    page.getByRole("heading", { name: "Epic ↔ Oracle Health (Cerner) Record Transfer" }),
  ).toBeVisible();

  await page.goto("/reconcile");
  await expect(page.getByRole("heading", { level: 1, name: "Reconcile outside records" })).toBeVisible();
  await expect(page.locator("table[aria-label='Patients'] tbody tr")).toHaveCount(10);
  await expect(page.locator("table[aria-label='Patients'] tbody tr").first()).toContainText(/\S/);

  expect(await syntheaDemoReadsSince(before)).toBe(10);
});

test("signing in as a demo viewer hides reconcile run buttons", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in as demo viewer" }).click();
  await expect(page).toHaveURL(/\/reconcile$/);
  await expect(page.getByRole("button", { name: /^Run/ })).toHaveCount(0);
  await expect(page.getByText("View only").first()).toBeVisible();
});

test("demo has no horizontal page scroll at phone width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/demo");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
