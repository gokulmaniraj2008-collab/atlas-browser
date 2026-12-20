import { test, expect } from "@playwright/test";

const BASE = process.env.ATLAS_TEST_BASE_URL ?? "http://127.0.0.1:4179";

test.beforeEach(async ({ page }) => {
  await page.goto(BASE);
  await expect(page.locator("iframe")).toBeVisible();
});

test("forces light surfaces under a dark host theme and fits narrow mobile width", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const frame = page.frameLocator("iframe");
  const shell = frame.locator(".shell");
  await expect(shell).toBeVisible();
  const colors = await frame.locator("body").evaluate((el) => ({
    background: getComputedStyle(el).backgroundColor,
    color: getComputedStyle(el).color,
    scheme: getComputedStyle(el).colorScheme,
    rootBg: getComputedStyle(document.documentElement).backgroundColor,
  }));
  expect(colors.background).toBe("rgb(255, 255, 255)");
  expect(colors.rootBg).toBe("rgb(255, 255, 255)");
  expect(colors.scheme).toContain("light");
  expect(colors.color).not.toBe("rgb(255, 255, 255)");
  const dimensions = await frame.locator(".shell").evaluate((el) => ({
    scroll: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
    shell: el.getBoundingClientRect().width,
  }));
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.viewport);
  expect(dimensions.shell).toBeLessThanOrEqual(dimensions.viewport);
  await page.screenshot({ path: "artifacts/atlas-mobile-dark-host-light.png", fullPage: true });
});

test("searches, opens a result, navigates back/forward, reloads, then home", async ({ page }) => {
  const frame = page.frameLocator("iframe");
  await frame.getByRole("textbox", { name: /search or enter/i }).fill("agriculture");
  await frame.getByRole("button", { name: "Go", exact: true }).click();
  await expect(frame.getByText("Results for")).toBeVisible();
  await expect(page.locator("#host-log")).toContainText('"name":"search_web"');
  await frame.getByRole("button", { name: "Example Article" }).click();
  await expect(frame.getByRole("heading", { name: "Example Article" })).toBeVisible();
  await frame.getByRole("button", { name: "Next page" }).click();
  await expect(page.locator("#host-log")).toContainText("https://example.com/next");
  await frame.getByRole("button", { name: "Go back" }).click();
  await frame.getByRole("button", { name: "Go back" }).click();
  await expect(frame.getByText("Results for")).toBeVisible();
  await frame.getByRole("button", { name: "Go forward" }).click();
  await expect(frame.getByRole("heading", { name: "Example Article" })).toBeVisible();
  await frame.getByRole("button", { name: "Reload page" }).click();
  await expect(page.locator("#host-log")).toContainText('"name":"open_page"');
  await frame.getByRole("button", { name: "Home" }).click();
  await expect(frame.getByText("Browse with Atlas")).toBeVisible();
  await expect(frame.getByRole("button", { name: "Go back" })).toBeDisabled();
});

test("shows server tool errors rather than leaving a loading indicator", async ({ page }) => {
  const frame = page.frameLocator("iframe");
  await frame.getByRole("textbox", { name: /search or enter/i }).fill("__tool_error__");
  await frame.getByRole("button", { name: "Go", exact: true }).click();
  await expect(frame.getByRole("alert")).toContainText("Search provider is unavailable");
  await expect(frame.locator(".spinner")).toHaveCount(0);
});

test("supports reader navigation commands and avoids claiming media playback", async ({ page }) => {
  const frame = page.frameLocator("iframe");
  await frame.getByRole("textbox", { name: /search or enter/i }).fill("Search agriculture");
  await frame.getByRole("button", { name: "Go", exact: true }).click();
  await expect(frame.getByText("Results for")).toBeVisible();
  await frame.getByRole("textbox", { name: /search or enter/i }).fill("Open the first result");
  await frame.getByRole("button", { name: "Go", exact: true }).click();
  await expect(frame.getByRole("heading", { name: "Example Article" })).toBeVisible();
  await frame.getByRole("textbox", { name: /search or enter/i }).fill("Go back");
  await frame.getByRole("button", { name: "Go", exact: true }).click();
  await expect(frame.getByText("Results for")).toBeVisible();
  await frame.getByRole("textbox", { name: /search or enter/i }).fill("Open YouTube and play a random Tamil song");
  await frame.getByRole("button", { name: "Go", exact: true }).click();
  await expect(frame.locator(".note")).toContainText("does not play audio or video");
});

test("live browser launch shows setup errors without faking a connected session", async ({ page }) => {
  const frame = page.frameLocator("iframe");
  await frame.getByRole("button", { name: "Launch live browser" }).click();
  await expect(frame.getByRole("alert")).toContainText("Unknown test tool");
  await expect(frame.getByRole("button", { name: "Launch live browser" })).toBeVisible();
  await expect(frame.locator("#remoteStatus")).toContainText("Browser setup error");
});

test("shows a visible animated pointer/ripple when a control is tapped", async ({ page }) => {
  const frame = page.frameLocator("iframe");
  await frame.getByRole("button", { name: "Home" }).click();
  const ripple = frame.locator(".ripple");
  await expect(ripple).toBeAttached();
  const pointer = frame.locator("#cursor");
  await expect(pointer).toHaveClass(/show/);
});


test("has no horizontal overflow at common narrow Android viewport widths", async ({ page }) => {
  const frame = page.frameLocator("iframe");
  for (const width of [320, 360, 393, 412]) {
    await page.setViewportSize({ width, height: 800 });
    const sizes = await frame.locator(".shell").evaluate((el) => ({
      scroll: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
      shell: el.getBoundingClientRect().width,
    }));
    expect(sizes.scroll, `horizontal scroll at ${width}px`).toBeLessThanOrEqual(sizes.viewport);
    expect(sizes.shell, `shell overflow at ${width}px`).toBeLessThanOrEqual(sizes.viewport);
  }
});


test("loads and searches without browser console or page errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));
  const frame = page.frameLocator("iframe");
  await frame.getByRole("textbox", { name: /search or enter/i }).fill("Search agriculture");
  await frame.getByRole("button", { name: "Go", exact: true }).click();
  await expect(frame.getByText("Results for")).toBeVisible();
  expect(errors).toEqual([]);
});
