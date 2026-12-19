import { captureScreenshot } from "./screenshots";
import { test, expect } from "@playwright/test";

test("@screenshots search provider errors are visible and controls recover", async ({ page }) => {
  await page.goto("http://127.0.0.1:4173/?error=1");
  const frame = page.frameLocator("#atlas");
  await frame.locator("#q").fill("force error");
  await frame.locator("#go").click();
  await expect(frame.getByRole("alert")).toContainText("Simulated search failure");
  await expect(frame.locator("#go")).toBeEnabled();
  await captureScreenshot(page, "test-results/screenshots/error-state-393x852.png");
});
