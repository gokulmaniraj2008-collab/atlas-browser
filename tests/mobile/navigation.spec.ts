import { captureScreenshot } from "./screenshots";
import { test, expect } from "@playwright/test";

test("search, open a result, navigate back/forward and reload; YouTube intent stays honest", async ({ page }) => {
  await page.goto("http://127.0.0.1:4173/");
  const frame = page.frameLocator("#atlas");
  await expect(frame.locator("html")).toHaveAttribute("data-host-ready", "true");
  await frame.locator("#q").fill("agriculture");
  await frame.locator("#go").click();
  await expect(frame.getByText("Agriculture journal — MDPI")).toBeVisible();
  await captureScreenshot(page, "test-results/screenshots/open-page-393x852.png");
  await frame.getByRole("button", { name: /Agriculture journal/ }).click();
  await expect(frame.locator(".page h1")).toContainText("Agriculture");
  await frame.locator("#back").click();
  await expect(frame.getByText("Agriculture journal — MDPI")).toBeVisible();
  await frame.locator("#forward").click();
  await expect(frame.locator(".page h1")).toContainText("Agriculture");
  await frame.locator("#reload").click();
  await expect(frame.locator(".page h1")).toContainText("Agriculture");
  await frame.locator("#home").click();
  await expect(frame.getByText("Browse with Atlas")).toBeVisible();
  await frame.locator("#q").fill("Open YouTube and play a random Tamil song");
  await frame.locator("#go").click();
  await expect(frame.locator(".note")).toContainText("does not play audio or video");
  await expect(frame.locator("iframe")).toHaveCount(0);
});

test("in-chat reader controls and animated cursor respond to user actions", async ({ page }) => {
  await page.goto("http://127.0.0.1:4173/");
  const frame = page.frameLocator("#atlas");
  await expect(frame.locator("#back")).toBeDisabled();
  await frame.locator("#q").fill("agriculture");
  await frame.locator("#go").click();
  await expect(frame.locator("#cursor")).toHaveClass(/show/);
  await expect(frame.getByRole("button", { name: /Agriculture journal/ })).toBeVisible();
  await frame.getByRole("button", { name: /Agriculture journal/ }).click();
  await expect(frame.locator(".page h1")).toContainText("Agriculture");
  await expect(frame.locator("#currentUrl")).toContainText("mdpi.com");
  await frame.locator("#reload").click();
  await expect(frame.locator(".page h1")).toContainText("Agriculture");
});
