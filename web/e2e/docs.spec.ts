import { expect, test } from "@playwright/test";

test("documents how a migration runs, and the contents follow the section in view", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("banner").getByRole("link", { name: "Docs" }).click();
  await page.waitForURL("/docs");

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Documentation");
  await expect(page.getByRole("banner").getByRole("link", { name: "Docs" })).toHaveAttribute("aria-current", "page");
  const contents = page.getByRole("navigation", { name: "Docs" });
  await expect(contents.getByRole("link")).toHaveCount(11);
  await expect(contents.getByRole("link", { name: "Introduction" })).toHaveAttribute("aria-current", "true");

  await contents.getByRole("link", { name: "The pipeline" }).click();
  await expect(page).toHaveURL("/docs#the-pipeline");
  const pipeline = page.getByRole("region", { name: "The pipeline" });
  await expect(pipeline).toBeInViewport();
  await expect(pipeline.getByRole("row")).toHaveCount(10);
  await expect(contents.getByRole("link", { name: "The pipeline" })).toHaveAttribute("aria-current", "true");

  const sealed = page.getByRole("region", { name: "Sealed containers" });
  await expect(sealed.getByRole("row", { name: /^test/ }).getByRole("cell").nth(1)).toHaveText("None");
  await expect(sealed.getByRole("row", { name: /^publish/ }).getByRole("cell").nth(2)).toHaveText("Yes");
  await expect(page.getByRole("region", { name: "Run it locally" })).toContainText("MIGRATIONS_API_TOKEN");
  expect(errors).toEqual([]);
});

test("the docs stay readable on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/docs");
  const contents = page.getByRole("navigation", { name: "Docs" });
  await contents.getByRole("link", { name: "Limitations" }).click();
  await expect(page.getByRole("region", { name: "Limitations" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
