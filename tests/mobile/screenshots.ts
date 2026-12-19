import type {Page} from "@playwright/test";
import {mkdirSync} from "node:fs";
export async function captureScreenshot(page:Page,path:string){
  mkdirSync("test-results/screenshots",{recursive:true});
  await page.screenshot({path,fullPage:true,timeout:20000});
  await page.context().pages()[0].waitForTimeout(0);
  await import("@playwright/test").then(({test})=>test.info().attach(path.split("/").pop()??"screenshot",{path,contentType:"image/png"}));
}
