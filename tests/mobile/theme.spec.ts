import {captureScreenshot} from "./screenshots";
import {test,expect} from "@playwright/test";
function rgb(value:string){const m=value.match(/\d+(?:\.\d+)?/g)?.map(Number)??[];return[m[0]??0,m[1]??0,m[2]??0];}
function luminance(value:string){const channels=rgb(value).map(n=>{n/=255;return n<=0.04045?n/12.92:Math.pow((n+0.055)/1.055,2.4);});return 0.2126*channels[0]+0.7152*channels[1]+0.0722*channels[2];}
function contrast(a:string,b:string){const x=luminance(a),y=luminance(b);return(Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);}
for(const hostTheme of ["light","dark"] as const){
 test("@screenshots light-only theme stays readable when host requests "+hostTheme,async({page})=>{
  test.info().annotations.push({type:"viewport",description:"393x852"},{type:"expected",description:"Atlas always renders light theme regardless of host theme; all normal text and controls meet 4.5:1 contrast."});
  await page.setViewportSize({width:393,height:852});await page.goto("http://127.0.0.1:4173/?theme="+hostTheme);
  const frame=page.frameLocator("#atlas");await expect(frame.locator("html")).toHaveAttribute("data-host-ready","true");
  await expect(frame.locator("html")).toHaveAttribute("data-theme","light");
  await frame.locator("#q").fill("agriculture");await frame.locator("#go").click();await expect(frame.getByText("Agriculture journal — MDPI")).toBeVisible();
  const metrics=await frame.locator(".result button").first().evaluate(el=>{const shell=getComputedStyle(document.querySelector(".shell")!),link=getComputedStyle(el),body=getComputedStyle(document.querySelector(".result p")!),button=getComputedStyle(document.querySelector("#go")!),input=getComputedStyle(document.querySelector("#q")!);return{background:shell.backgroundColor,link:link.color,text:body.color,buttonBackground:button.backgroundColor,buttonText:button.color,inputBackground:input.backgroundColor,inputText:input.color,placeholder:getComputedStyle(document.querySelector("#q"),"::placeholder").color};});
  expect(contrast(metrics.link,metrics.background),"link contrast").toBeGreaterThanOrEqual(4.5);
  expect(contrast(metrics.text,metrics.background),"body text contrast").toBeGreaterThanOrEqual(4.5);
  expect(contrast(metrics.buttonText,metrics.buttonBackground),"button contrast").toBeGreaterThanOrEqual(4.5);
  expect(contrast(metrics.inputText,metrics.inputBackground),"input text contrast").toBeGreaterThanOrEqual(4.5);
  expect(contrast(metrics.placeholder,metrics.inputBackground),"placeholder contrast").toBeGreaterThanOrEqual(4.5);
  await frame.locator("#q").evaluate(el=>el.focus({focusVisible:true}));const focus=await frame.locator("#q").evaluate(el=>({outline:getComputedStyle(el).outlineStyle,width:getComputedStyle(el).outlineWidth,shadow:getComputedStyle(el).boxShadow}));
  expect(focus.outline==="none"&&focus.shadow==="none","input focus indicator must be visible").toBeFalsy();
  if(hostTheme==="light")await captureScreenshot(page,"test-results/screenshots/theme-light-393x852.png");
 });
}