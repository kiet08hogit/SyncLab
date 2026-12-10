import { expect, signIn, test } from "./fixtures";

const HEADLINE = "Breaking changes, fixed in a pull request.";

test("shows visitors the landing page, and signing in opens the dashboard", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(HEADLINE);
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  await expect(page.getByRole("banner").getByRole("link", { name: "Docs" })).toHaveAttribute("href", "/docs");
  await expect(page.getByRole("banner").getByRole("link", { name: "SyncLab on GitHub" })).toHaveAttribute(
    "href",
    "https://github.com/kiet08hogit/SyncLab",
  );
  await expect(page.locator("[data-task-queue]")).toBeVisible();

  await page.getByRole("link", { name: "How it works" }).first().click();
  await expect(page.getByRole("region", { name: "How it works" })).toBeInViewport();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("region", { name: "How it works" }).locator("video")).toHaveCount(0);

  await page.getByRole("link", { name: "Continue with GitHub" }).first().click();
  await page.waitForURL("/dashboard");
  await expect(page.getByText("Sample data.")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("lets a signed-in user open the home page and return there from the dashboard", async ({ page }) => {
  await signIn(page, "/dashboard");
  await expect(page.getByRole("link", { name: "Previous" })).toHaveAttribute("href", "/");
  await expect(page.getByRole("link", { name: "octo-e2e" })).toBeVisible();
  await page.getByRole("link", { name: "Previous" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(HEADLINE);
  const account = page.getByRole("banner").getByRole("button", { name: "octo-e2e" });
  await expect(account).toBeVisible();
  await expect(page.getByRole("banner").getByRole("link", { name: /Log in/ })).toHaveCount(0);
  await account.click();
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
});

test("shows a signed-out visitor an API migration on the dashboard", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page.getByText("Sample data.")).toBeVisible();
  await expect(page.getByRole("table")).toContainText("claude-sonnet-4-5-20250929");
  await expect(page.getByRole("table")).toContainText("claude-sonnet-5-5");
});

test("forwards old dashboard links that used to live at /", async ({ page }) => {
  await page.goto("/?status=FAILED");
  await expect(page).toHaveURL("/dashboard?status=FAILED");
  await expect(page.getByRole("table")).toContainText("Failed");
});

test("the jobs terminal keeps processing queued migrations without stopping", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const board = page.locator("[data-task-queue]");
  await board.scrollIntoViewIfNeeded();
  await expect(board).toContainText("Migration jobs");
  const tasks = board.getByRole("list", { name: "Migration tasks" }).getByRole("listitem");
  await expect(tasks).toHaveCount(5);
  await expect(tasks.filter({ hasText: "Executing" })).toHaveCount(2);
  await expect(tasks.filter({ hasText: "Queued" })).toHaveCount(2);
  const first = await tasks.first().locator("code").textContent();
  await expect(tasks.first().locator("code")).not.toHaveText(first!, { timeout: 5_000 });
  await expect(board).toContainText(/(?:[5-9]|\d{2,}) pull requests opened/, { timeout: 8_000 });
  await expect(board.getByRole("button")).toHaveCount(0);
});

test("holds still for reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const hero = page.locator("[data-terminal-hero]");
  await expect(hero).toHaveAttribute("data-motion", "reduced");
  const film = hero.locator("video");
  await expect(film).not.toHaveAttribute("src");
  await expect(film).toHaveAttribute("poster", "/videos/hero-terminal-poster.webp");
  const board = page.locator("[data-task-queue]");
  await board.scrollIntoViewIfNeeded();
  const first = board.getByRole("listitem").first();
  const job = await first.textContent();
  await page.waitForTimeout(2_000);
  await expect(first).toHaveText(job!);
  await expect(board.getByRole("button")).toHaveCount(0);
});

test("offers the planned MCP install command, marked as coming soon", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  const install = page.locator("[data-mcp-install]");
  await expect(install).toContainText("npx -y @synclab/mcp");
  await expect(install).toContainText("Coming soon");
  await expect(async () => {
    await install.getByRole("button", { name: /Copy install command|Copied/ }).click();
    await expect(install.getByRole("button", { name: "Copied" })).toBeVisible({ timeout: 500 });
  }).toPass();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("npx -y @synclab/mcp");
});

test("shows a Stripe bump failing CI before SyncLab steps in", async ({ page }) => {
  await page.goto("/");
  const section = page.getByRole("region", { name: "A dependency bump turns your CI red." });
  await expect(section).toContainText("stripe.paymentIntents.create");
  const run = section.getByRole("group", { name: "Example CI run" });
  await expect(run).toContainText("Bump stripe from 17.7.0 to 18.0.0");
  await expect(run).toContainText("Failed");
  await expect(run).toContainText("error TS2353");
  await expect(section).toContainText("Illustrative example");
});

test("plays the terminal run behind the headline and pauses it off screen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const hero = page.locator("[data-terminal-hero]");
  await expect(hero).toHaveAttribute("aria-hidden", "true");
  await expect(hero).toHaveAttribute("data-motion", "full");
  const film = hero.locator("video");
  await expect(film).toHaveAttribute("src", "/videos/hero-terminal.mp4");
  expect(await film.evaluate((element) => (element as HTMLVideoElement).muted)).toBe(true);
  await expect.poll(() => film.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  await page.getByRole("region", { name: "How it works", exact: true }).scrollIntoViewIfNeeded();
  await expect.poll(() => film.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  const triggers = page.locator("h2:text-is('What starts a migration') + ul");
  await expect(triggers.getByRole("listitem")).toHaveCount(5);
  await expect(triggers).toContainText("POST /migrations");
});

test("keeps the hero readable when the video cannot load", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/videos/hero-terminal.mp4", (route) => route.abort());
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(HEADLINE);
  await expect(page.locator("[data-terminal-hero] video")).toHaveAttribute("poster", "/videos/hero-terminal-poster.webp");
  expect(errors).toEqual([]);
});

test("shows which sandbox phases are sealed off from the network", async ({ page }) => {
  await page.goto("/");
  const sandbox = page.getByRole("region", { name: "Your code runs sealed off." });
  const table = sandbox.getByRole("table", { name: "One container per phase" });
  await expect(table.getByRole("row")).toHaveCount(8);
  const test = table.getByRole("row", { name: /^test/ });
  await expect(test).toHaveAttribute("data-sealed", "");
  await expect(test.getByRole("cell").nth(0)).toHaveText("None");
  const validate = table.getByRole("row", { name: /^validate/ });
  await expect(validate).toHaveAttribute("data-sealed", "");
  await expect(validate.getByRole("cell").nth(0)).toHaveText("None");
  await expect(table.locator("tr[data-sealed]")).toHaveCount(2);
  await expect(table.getByRole("row", { name: /^publish/ }).getByRole("cell").nth(1)).toHaveText("Yes");
});

test("lets visitors pick a repository and switch its settings", async ({ page }) => {
  await page.goto("/");
  const rules = page.getByRole("region", { name: "Each repository, on its own terms." });
  await expect(rules.getByRole("button", { name: "Show acme/assistant" })).toHaveAttribute("aria-pressed", "true");
  await expect(rules.getByRole("tab", { name: "Triggers" })).toHaveAttribute("aria-selected", "true");
  const renovate = rules.getByRole("switch", { name: "Renovate" });
  await expect(renovate).toHaveAttribute("aria-checked", "false");
  await expect(async () => {
    await renovate.click();
    await expect(renovate).toHaveAttribute("aria-checked", "true", { timeout: 500 });
  }).toPass();
  await expect(rules.locator('[data-depth="0"]')).toContainText("Renovate");

  await rules.getByRole("button", { name: "Show acme/payments" }).click();
  await expect(rules.getByRole("button", { name: "Show acme/payments" })).toHaveAttribute("aria-pressed", "true");
  await rules.getByRole("tab", { name: "Packages" }).click();
  const express = rules.getByRole("switch", { name: "express" });
  await expect(express).toHaveAttribute("aria-checked", "false");
  await express.click();
  await expect(rules.locator('[data-depth="0"]')).toContainText("express");
  await expect(rules).toContainText("Illustrative example");
});

test("names the APIs and SDKs it keeps pace with", async ({ page }) => {
  await page.goto("/");
  const strip = page.getByRole("region", { name: "Keeps pace with your APIs and SDKs." });
  for (const name of ["OpenAI", "Claude", "Stripe", "Salesforce"]) {
    await expect(strip.getByRole("listitem").filter({ hasText: name })).toBeVisible();
  }
});

test("compact screens keep the jobs terminal readable", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/#how");
  const board = page.locator("[data-task-queue]");
  await expect(board).toBeVisible();
  await expect(board.getByRole("listitem").last()).toBeInViewport();
  const box = await board.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
});

test("the debugging section shows its three features and opens example logs", async ({ page }) => {
  await page.goto("/");
  const capabilities = page.getByRole("region", { name: "Every run, on record" });
  await expect(capabilities.getByRole("article")).toHaveCount(3);
  await expect(capabilities.getByRole("heading", { name: "Failure alerts" })).toBeVisible();
  await expect(capabilities.getByRole("heading", { name: "Filter by status" })).toBeVisible();
  await expect(capabilities.getByRole("heading", { name: "Every fix is a pull request" })).toBeVisible();
  await expect(capabilities.getByText("synclab/api-openai-7f3a", { exact: true })).toBeVisible();
  await expect(capabilities.getByRole("img", { name: "OpenAI" })).toHaveCount(1);
  await expect(capabilities.getByRole("img", { name: "npm", exact: true })).toHaveCount(1);
  await capabilities.getByText("View logs", { exact: true }).click();
  await expect(capabilities.getByText("No pull request opened", { exact: false })).toBeVisible();
  await expect(capabilities.getByText("acme/assistant", { exact: true })).toBeVisible();
});

for (const width of [320, 360, 390, 768, 1024, 1440]) {
  test(`fits ${width}px without sideways scrolling`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(page.locator("[data-workflow-showcase]")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const header = page.locator("header").first();
    const wordmark = await header.getByText("SyncLab", { exact: true }).boundingBox();
    const action = await header.getByRole("link", { name: "Continue with GitHub" }).boundingBox();
    expect(action!.x - (wordmark!.x + wordmark!.width)).toBeGreaterThanOrEqual(12);
    expect(action!.x + action!.width).toBeLessThanOrEqual(width);
  });
}

test("keeps the app around a page that does not exist", async ({ page }) => {
  await page.goto("/no-such-page");
  await expect(page.getByRole("heading", { name: "This page does not exist" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Migrations" })).toHaveAttribute(
    "href",
    "/dashboard",
  );
});

test("keeps the focused landing sections and links onward from the footer", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("region", { name: "FAQ" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "FAQ", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Migration queue" })).toHaveCount(0);
  await expect(page.getByText("Your code. Your tests.", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("contentinfo")).toContainText("All rights reserved by SyncLab");
  await expect(page.getByRole("contentinfo")).not.toContainText("opened as pull requests");
  const footer = page.getByRole("navigation", { name: "Footer" });
  await expect(footer.getByRole("link", { name: "Dashboard" })).toHaveAttribute("href", "/dashboard");
  await expect(footer.getByRole("link", { name: "Source on GitHub" })).toHaveAttribute("href", "https://github.com/kiet08hogit/SyncLab");
  await expect(footer.getByRole("link", { name: "Docs" })).toHaveAttribute("href", "/docs");
  await page.getByRole("contentinfo").getByRole("link", { name: /Sign in with GitHub/ }).click();
  await page.waitForURL("/dashboard");
});

test("leaves the dashboard intact after a client-side visit, and Back returns to the landing page", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.locator("[data-workflow-showcase]")).toBeVisible();
  await page.getByRole("banner").getByRole("link", { name: "How it works" }).click();
  await expect(page.getByRole("region", { name: "How it works" })).toBeInViewport();

  // A client-side navigation: Next keeps the landing page mounted but hidden.
  await page.getByRole("navigation", { name: "Footer" }).getByRole("link", { name: "Dashboard" }).click();
  await page.waitForURL("/dashboard");
  await expect(page.getByRole("heading", { level: 1, name: "Migrations" })).toBeVisible();
  await page.waitForTimeout(1_500);
  expect(errors).toEqual([]);
  // The dashboard paints its own dark theme background.
  const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(background).toBe("rgb(18, 19, 23)");

  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(HEADLINE);
});

test("plays the intro once, and not again on Back", async ({ page }) => {
  await page.goto("/");
  const root = page.locator("[data-landing]");
  await expect(root).toHaveAttribute("data-intro", "playing");
  const firstWord = page.getByRole("heading", { level: 1 }).locator(".intro-word").first();
  expect(await firstWord.evaluate((element) => getComputedStyle(element).animationName)).toBe("landing-rise");
  await expect(root).toHaveAttribute("data-intro", "done", { timeout: 5_000 });

  await page.getByRole("navigation", { name: "Footer" }).getByRole("link", { name: "Dashboard" }).click();
  await page.waitForURL("/dashboard");
  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(root).toHaveAttribute("data-intro", "done");
  expect(await firstWord.evaluate((element) => getComputedStyle(element).animationName)).toBe("none");
});

test("skips the intro for reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const firstWord = page.getByRole("heading", { level: 1 }).locator(".intro-word").first();
  expect(await firstWord.evaluate((element) => getComputedStyle(element).animationName)).toBe("none");
});
