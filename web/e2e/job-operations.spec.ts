import { expect, seedChange, seedJob, signIn, sql, test } from "./fixtures";

const ID = "22222222-2222-4222-8222-000000000099";

test("cancels a queued job, preserves metadata and exposes the cancelled filter", async ({ page }) => {
  seedJob({ id: ID, dependency: "zod", version: "4.1.0", status: "QUEUED", createdAgo: 4 });
  await signIn(page, `/jobs/${ID}`);
  await expect(page.getByText(ID, { exact: true })).toBeVisible();
  await expect(page.getByText("Dependency update", { exact: true })).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancel migration", exact: true }).click();
  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel migration" })).toHaveCount(0);
  expect(sql(`SELECT status FROM migration_jobs WHERE id = '${ID}'`)).toBe("CANCELLED");
  expect(sql(`SELECT count(*) FROM execution_logs WHERE job_id = '${ID}' AND step = 'CANCELLED'`)).toBe("1");
  await page.goto("/dashboard?status=CANCELLED");
  await expect(page.getByRole("table").getByRole("link", { name: /zod/ })).toBeVisible();
});

test("paginates without losing search or repository filters", async ({ page }) => {
  seedJob({ id: ID, dependency: "zod-0", version: "4.1.0", status: "COMPLETED", createdAgo: 4 });
  sql(`INSERT INTO migration_jobs (repository_id, dependency_name, target_version, status, created_at)
    SELECT repository_id, 'zod-' || n, '4.1.0', 'COMPLETED', created_at FROM migration_jobs CROSS JOIN generate_series(1, 25) n WHERE id = '${ID}'`);
  await signIn(page, "/dashboard?status=COMPLETED&repo=acme%2Fweb&q=zod");
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(26);
  await page.getByRole("link", { name: "Next page" }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByRole("searchbox")).toHaveValue("zod");
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(2);
  await expect(page.getByRole("link", { name: "Next page" })).toHaveCount(0);
  await page.getByRole("link", { name: "Previous page" }).click();
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(26);
});

test("publishing jobs remain visible but cannot be cancelled", async ({ page }) => {
  seedJob({ id: ID, dependency: "zod", version: "4.1.0", status: "IN_PROGRESS", createdAgo: 4 });
  sql(`UPDATE migration_jobs SET status = 'PUBLISHING' WHERE id = '${ID}'`);
  await signIn(page, `/jobs/${ID}`);
  await expect(page.getByText("Publishing", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel migration" })).toHaveCount(0);
});

test("manually restarts a cancelled migration without replacing its history", async ({ page }) => {
  seedJob({ id: ID, dependency: "zod", version: "4.1.0", status: "QUEUED", createdAgo: 4 });
  sql(`UPDATE migration_jobs SET status = 'CANCELLED' WHERE id = '${ID}'`);
  await signIn(page, `/jobs/${ID}`);
  await page.getByRole("button", { name: "Restart migration" }).click();
  await expect(page.getByRole("list", { name: "Waiting for a worker" })).toBeVisible();
  expect(sql(`SELECT status FROM migration_jobs WHERE id = '${ID}'`)).toBe("QUEUED");
  expect(sql("SELECT count(*) FROM migration_jobs")).toBe("1");
  expect(sql(`SELECT count(*) FROM execution_logs WHERE job_id = '${ID}' AND step = 'RESTARTED'`)).toBe("1");
});

test("keeps cancellation closed while a queued job is still awaiting publication recovery", async ({ page }) => {
  seedJob({ id: ID, dependency: "zod", version: "4.1.0", status: "QUEUED", createdAgo: 4 });
  sql(`UPDATE migration_jobs SET publication_pending = true WHERE id = '${ID}'`);
  await signIn(page, `/jobs/${ID}`);
  await expect(page.getByRole("list", { name: "Waiting for a worker" })).toBeVisible();
  await expect(page.getByText("cancellation is no longer available")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel migration" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry migration" })).toHaveCount(0);
});

test("shows the real sandbox stage while publication recovery reruns", async ({ page }) => {
  seedJob({ id: ID, dependency: "zod", version: "4.1.0", status: "IN_PROGRESS", createdAgo: 4,
    logs: [{ step: "STARTED", output: "Starting recovery", ago: 3 }, { step: "CLONE", output: "Cloned", ago: 2 }] });
  sql(`UPDATE migration_jobs SET status = 'PUBLISHING', publication_pending = true WHERE id = '${ID}'`);
  await signIn(page, `/jobs/${ID}`);
  await expect(page.getByRole("list", { name: "Running changelog (stage 2 of 8)" })).toBeVisible();
});


test("manually restarts a cancelled API-change migration", async ({ page }) => {
  const change = "22222222-2222-4222-8222-000000000098";
  seedChange({ id: change, provider: "anthropic", field: "retired-model", evidence: "This model is retired and must be replaced.", status: "confirmed" });
  seedJob({ id: ID, dependency: "zod", version: "4.1.0", status: "QUEUED", createdAgo: 4 });
  sql(`UPDATE migration_jobs SET kind = 'api_change', dependency_name = NULL, target_version = NULL, breaking_change_id = '${change}', status = 'CANCELLED' WHERE id = '${ID}'`);
  await signIn(page, `/jobs/${ID}`);
  await page.getByRole("button", { name: "Restart migration" }).click();
  await expect(page.getByRole("list", { name: "Waiting for a worker" })).toBeVisible();
  expect(sql(`SELECT kind, status FROM migration_jobs WHERE id = '${ID}'`)).toBe("api_change|QUEUED");
});
