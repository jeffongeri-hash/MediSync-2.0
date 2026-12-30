import { expect, test } from "@playwright/test";

const GATE_PATIENT = "c4a5ef89-933c-c428-8fa7-4a26d9f621a9"; // Synthea seed 3 source Patient.id

test("a dry-run transfer job runs over the API and its status can be read back", async ({
  request,
}) => {
  const res = await request.post("/api/transfer", { data: { patient: GATE_PATIENT } });
  expect(res.status()).toBe(200);
  const job = await res.json();
  expect(job).toMatchObject({
    status: "SUCCEEDED",
    dryRun: true,
    targetProfile: "us-core@6.1.0",
    resourcesExcluded: 0,
  });
  expect(job.completeness).toBeGreaterThan(0.95);
  expect(job.report).toContain("# Transfer fidelity report");
  expect(job).not.toHaveProperty("bundle");

  const again = await request.get(`/api/transfer/${job.id}`);
  expect(again.status()).toBe(200);
  expect(await again.json()).toMatchObject({
    id: job.id,
    status: "SUCCEEDED",
    bundleSha256: job.bundleSha256,
  });
});

test("on /demo a provider runs the Epic to Cerner transfer and the identity gate blocks a mismatched fax page", async ({
  page,
}) => {
  await page.goto("/demo");
  const pipeline = page.getByTestId("transfer-pipeline");
  await expect(
    pipeline.getByRole("heading", { name: "Epic ↔ Oracle Health (Cerner) Record Transfer" }),
  ).toBeVisible();
  await expect(pipeline.getByRole("tab", { name: "Epic → Cerner" })).toBeVisible();
  await pipeline.getByTestId("run-transfer-btn").click();
  await expect(pipeline.getByTestId("run-transfer-btn")).toContainText("Verified in Cerner", {
    timeout: 15_000,
  });
  await expect(pipeline.getByTestId("transfer-result-chip")).toContainText("Verified in Cerner");

  await pipeline.getByTestId("fax-sample-btn").click();
  await expect(pipeline.getByText("5/6 pages verified · Page 4 blocked")).toBeVisible({
    timeout: 10_000,
  });
  await expect(pipeline.getByText(/Page 4 MRN 849298 \/ DOB mismatch quarantined/)).toBeVisible();
});

test("the send API refuses a second send of the same dry run and a real dry run's bad target", async ({
  request,
}) => {
  const dry = await (
    await request.post("/api/transfer", { data: { patient: GATE_PATIENT } })
  ).json();
  const first = await request.post(`/api/transfer/${dry.id}/send`, { data: { target: "ehrb" } });
  expect(first.status()).toBe(200);
  const sent = await first.json();
  expect(sent).toMatchObject({ dryRun: false, approvedJobId: dry.id, target: "ehrb" });
  expect(sent.delivery.targetPatientId).toMatch(/^rx-\d+$/);
  expect(sent.bundleSha256).toBe(dry.bundleSha256);

  const again = await request.post(`/api/transfer/${dry.id}/send`, { data: { target: "ehrb" } });
  expect(again.status()).toBe(409);
  const other = await (
    await request.post("/api/transfer", { data: { patient: GATE_PATIENT } })
  ).json();
  expect(
    (await request.post(`/api/transfer/${other.id}/send`, { data: { target: "epic" } })).status(),
  ).toBe(409);
  expect((await request.post(`/api/transfer/${other.id}/send`, { data: {} })).status()).toBe(400);
});

test("the transfer API rejects bad input and unknown ids", async ({ request }) => {
  expect((await request.post("/api/transfer", { data: { dryRun: true } })).status()).toBe(400);
  expect(
    (await request.post("/api/transfer", { data: { patient: "no-such-patient" } })).status(),
  ).toBe(404);
  expect((await request.get("/api/transfer/00000000-0000-4000-8000-000000000000")).status()).toBe(
    404,
  );
  expect((await request.get("/api/transfer/not-a-uuid")).status()).toBe(404);
});
