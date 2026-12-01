import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

import { API_PORT } from "./ports";
import { USER_TOKEN } from "./stub";
import { expect, seedJob, signIn, sql, test } from "./fixtures";

const EVIDENCE = "/Users/hokiet.nguyen/.no-mistakes/evidence/01M8QQEG5TR5DB2BZ7NWQ1V9MF";
const API = `http://127.0.0.1:${API_PORT}`;
const ID = "22222222-2222-4222-8222-000000000099";

mkdirSync(EVIDENCE, { recursive: true });

const notes: string[] = [];

function note(line: string) {
  notes.push(line);
  writeFileSync(`${EVIDENCE}/ui-api-transcript.txt`, `${notes.join("\n")}\n`);
}

async function api(method: string, path: string, body?: unknown) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${USER_TOKEN}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  note(`${method} ${path} -> ${response.status} ${text}`);
  return { status: response.status, text };
}

async function shot(page: import("@playwright/test").Page, name: string) {
  await page.screenshot({ path: `${EVIDENCE}/${name}.png`, fullPage: true });
}

test("cancels a running migration and keeps it in the cancelled history", async ({ page }) => {
  seedJob({ id: ID, dependency: "zod", version: "4.1.0", status: "IN_PROGRESS", createdAgo: 4, logs: [{ step: "STARTED", output: "phase running", ago: 1 }] });
  await signIn(page, `/jobs/${ID}`);
  await expect(page.getByRole("button", { name: "Cancel migration", exact: true })).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancel migration", exact: true }).click();
  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel migration" })).toHaveCount(0);
  expect(sql(`SELECT status FROM migration_jobs WHERE id = '${ID}'`)).toBe("CANCELLED");
  expect(sql(`SELECT count(*) FROM execution_logs WHERE job_id = '${ID}' AND step = 'CANCELLED'`)).toBe("1");
  expect(sql(`SELECT count(*) FROM execution_logs WHERE job_id = '${ID}' AND step = 'RESTARTED'`)).toBe("0");
  expect(sql(`SELECT count(*) FROM execution_logs WHERE job_id = '${ID}' AND step = 'STARTED'`)).toBe("1");
  await shot(page, "cancel-running-job");
  await page.goto("/dashboard?status=CANCELLED");
  await expect(page.getByRole("table").getByRole("link", { name: /zod/ })).toBeVisible();
  await shot(page, "cancelled-history-filter");
});

test("refuses cancellation once a job is publishing, finished, or still awaiting publication", async ({ page }) => {
  seedJob({ id: ID, dependency: "zod", version: "4.1.0", status: "IN_PROGRESS", createdAgo: 4 });
  sql(`UPDATE migration_jobs SET status = 'PUBLISHING', publication_pending = true WHERE id = '${ID}'`);
  await signIn(page, `/jobs/${ID}`);
  await expect(page.getByText("Publishing", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel migration" })).toHaveCount(0);
  await expect(page.getByText("cancellation is no longer available")).toBeVisible();
  await shot(page, "publishing-no-cancel");
  const publishing = await api("POST", `/migrations/${ID}/cancel`);
  expect(publishing.status).toBe(409);
  expect(sql(`SELECT status, publication_pending FROM migration_jobs WHERE id = '${ID}'`)).toBe("PUBLISHING|t");

  sql(`UPDATE migration_jobs SET status = 'COMPLETED', publication_pending = false WHERE id = '${ID}'`);
  expect((await api("POST", `/migrations/${ID}/cancel`)).status).toBe(409);
  sql(`UPDATE migration_jobs SET status = 'FAILED', error_message = 'suite failed' WHERE id = '${ID}'`);
  expect((await api("POST", `/migrations/${ID}/cancel`)).status).toBe(409);
  sql(`UPDATE migration_jobs SET status = 'QUEUED', publication_pending = true, error_message = NULL WHERE id = '${ID}'`);
  await page.goto(`/jobs/${ID}`);
  await expect(page.getByText("cancellation is no longer available")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel migration" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry migration" })).toHaveCount(0);
  await shot(page, "queued-backoff-closed-fence");
  const closed = await api("POST", `/migrations/${ID}/cancel`);
  expect(closed.status).toBe(409);
  expect(sql(`SELECT status, publication_pending FROM migration_jobs WHERE id = '${ID}'`)).toBe("QUEUED|t");
});

test("an automatic trigger leaves a cancelled migration cancelled", async () => {
  seedJob({ id: ID, dependency: "zod", version: "4.1.0", status: "QUEUED", createdAgo: 4, logs: [{ step: "STARTED", output: "earlier attempt kept", ago: 2 }] });
  sql(`UPDATE migration_jobs SET status = 'CANCELLED' WHERE id = '${ID}'`);
  const again = await api("POST", "/migrations", { repoFullName: "acme/web", dependencyName: "zod", targetVersion: "4.1.0" });
  expect(again.status).toBe(202);
  expect(again.text).toContain('"queued":false');
  expect(again.text).toContain('"status":"CANCELLED"');
  expect(sql(`SELECT status FROM migration_jobs WHERE id = '${ID}'`)).toBe("CANCELLED");
  expect(sql("SELECT count(*) FROM migration_jobs")).toBe("1");
  expect(sql(`SELECT count(*) FROM execution_logs WHERE job_id = '${ID}' AND output = 'earlier attempt kept'`)).toBe("1");
  expect(sql(`SELECT count(*) FROM execution_logs WHERE job_id = '${ID}' AND step = 'RESTARTED'`)).toBe("0");
});

test("restart keeps earlier logs", async ({ page }) => {
  seedJob({ id: ID, dependency: "zod", version: "4.1.0", status: "QUEUED", createdAgo: 4, logs: [{ step: "STARTED", output: "earlier attempt kept", ago: 2 }] });
  sql(`UPDATE migration_jobs SET status = 'CANCELLED' WHERE id = '${ID}'`);
  await signIn(page, `/jobs/${ID}`);
  await page.getByRole("button", { name: "Restart migration" }).click();
  await expect(page.getByRole("list", { name: "Waiting for a worker" })).toBeVisible();
  await expect(page.getByText("earlier attempt kept")).toBeVisible();
  expect(sql(`SELECT status FROM migration_jobs WHERE id = '${ID}'`)).toBe("QUEUED");
  expect(sql(`SELECT count(*) FROM execution_logs WHERE job_id = '${ID}' AND step = 'RESTARTED'`)).toBe("1");
  expect(sql(`SELECT count(*) FROM execution_logs WHERE job_id = '${ID}' AND step = 'STARTED' AND output = 'earlier attempt kept'`)).toBe("1");
  await shot(page, "restart-keeps-history");
});

test("paginates the dashboard without dropping search or repository", async ({ page }) => {
  seedJob({ id: ID, dependency: "zod-0", version: "4.1.0", status: "COMPLETED", createdAgo: 4 });
  sql(`INSERT INTO migration_jobs (repository_id, dependency_name, target_version, status, created_at)
    SELECT repository_id, 'zod-' || n, '4.1.0', 'COMPLETED', created_at FROM migration_jobs CROSS JOIN generate_series(1, 25) n WHERE id = '${ID}'`);
  await signIn(page, "/dashboard?status=COMPLETED&repo=acme%2Fweb&q=zod");
  await page.getByRole("link", { name: "Next page" }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByRole("searchbox")).toHaveValue("zod");
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(2);
  await shot(page, "dashboard-page-2");
});

test("a failed queue add shows the queue error and leaves the cancelled history", async ({ page }) => {
  test.setTimeout(60_000);
  seedJob({ id: ID, dependency: "zod", version: "4.1.0", status: "QUEUED", createdAgo: 4, logs: [{ step: "STARTED", output: "earlier attempt kept", ago: 2 }] });
  sql(`UPDATE migration_jobs SET status = 'CANCELLED' WHERE id = '${ID}'`);
  await signIn(page, `/jobs/${ID}`);
  const redis = process.env.E2E_REDIS_CONTAINER!;
  const redisCli = (...args: string[]) => execFileSync("docker", ["exec", redis, "redis-cli", ...args], { encoding: "utf8" });
  try {
    redisCli("CONFIG", "SET", "maxmemory-policy", "noeviction");
    redisCli("CONFIG", "SET", "maxmemory", "1");
    await page.getByRole("button", { name: "Restart migration" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Could not queue restart. Try again." })).toBeVisible();
    await expect(page.getByText("Could not queue restart. Try again.")).toHaveCount(2);
    expect(sql(`SELECT status, error_message FROM migration_jobs WHERE id = '${ID}'`)).toBe("CANCELLED|Could not queue restart. Try again.");
    expect(sql(`SELECT count(*) FROM execution_logs WHERE job_id = '${ID}' AND step = 'RESTARTED'`)).toBe("0");
    expect(sql(`SELECT count(*) FROM execution_logs WHERE job_id = '${ID}' AND output = 'earlier attempt kept'`)).toBe("1");
    await shot(page, "restart-queue-error");
  } finally {
    redisCli("CONFIG", "SET", "maxmemory", "0");
  }
});
