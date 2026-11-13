import { expect, seedJob, signIn, sql, test } from "./fixtures";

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
