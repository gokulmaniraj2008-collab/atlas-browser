import {captureScreenshot} from "./screenshots";
import {test,expect} from "@playwright/test";
test("search, select a result, open a page and return to results",async({page})=>{await page.goto("http://127.0.0.1:4173/");const frame=page.frameLocator("#atlas");await expect(frame.locator("html")).toHaveAttribute("data-host-ready","true");await frame.locator("#q").fill("agriculture");await frame.locator("#go").click();await expect(frame.getByText("Agriculture journal — MDPI")).toBeVisible();await frame.getByText("Agriculture journal — MDPI").click();await expect(frame.locator(".page h2")).toContainText("Agriculture");await expect(frame.locator(".page article")).toContainText("peer-reviewed");await captureScreenshot(page,"test-results/screenshots/open-page-393x852.png");await frame.locator("#browserBack").click();await expect(frame.getByText("Agriculture journal — MDPI")).toBeVisible();await expect(frame.locator("#browserAddress")).toContainText("Search: agriculture");await frame.locator("#browserForward").click();await expect(frame.locator(".page h2")).toContainText("Agriculture");await frame.locator("#browserReload").click();await expect(frame.locator(".page h2")).toContainText("Agriculture");await frame.getByRole("button",{name:/Back to results/i}).click();await expect(frame.getByText("Agriculture journal — MDPI")).toBeVisible();await frame.locator("#q").fill("open YouTube and play a random Tamil song");await frame.locator("#go").click();await expect(frame.locator(".random-video")).toContainText("Random Tamil song selected");await frame.getByRole("button",{name:"Open and play on YouTube"}).click();await expect(frame.locator(".youtube-player iframe")).toHaveAttribute("src",/youtube-nocookie\\.com\\/embed\\//);await expect(frame.getByText("If playback is blocked or unavailable")).toBeVisible();});
test("in-chat browser chrome and animated cursor respond to controls",async({page})=>{
 await page.goto("http://127.0.0.1:4173/");
 const frame=page.frameLocator("#atlas");
 await expect(frame.locator("#browserBack")).toBeDisabled();
 await expect(frame.locator("#browserAddress")).toContainText("New tab");
 await frame.locator("#q").fill("agriculture");
 await frame.locator("#go").click();
 await expect(frame.locator("#atlas-cursor")).toHaveClass(/visible/);
 await expect(frame.getByText("Agriculture journal — MDPI")).toBeVisible();
 await frame.getByText("Agriculture journal — MDPI").click();
 await expect(frame.locator(".page h2")).toContainText("Agriculture");
 await expect(frame.locator("#browserAddress")).toContainText("mdpi.com");
 await frame.locator("#browserReload").click();
 await expect(frame.locator(".page h2")).toContainText("Agriculture");
});
