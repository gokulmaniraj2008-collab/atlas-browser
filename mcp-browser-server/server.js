import express from "express";
import cors from "cors";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";

const app = express();
const PORT = Number(process.env.PORT || 3000);
const AUTH_TOKEN = process.env.MCP_AUTH_TOKEN;
const sessions = new Map();
const fallbackSessions = new Map();
let browserPromise;

app.disable("x-powered-by");
app.use(cors({ origin: process.env.CORS_ORIGIN || "*", methods: ["GET","POST","OPTIONS"], allowedHeaders: ["Content-Type","Authorization","mcp-session-id"], exposedHeaders: ["mcp-session-id"] }));
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req,res) => res.status(200).type("text/plain").send("ok"));
app.use((req,res,next) => {
  if (!AUTH_TOKEN) return res.status(503).json({ error: "MCP_AUTH_TOKEN is not configured." });
  if (req.path === "/health") return next();
  const token = req.get("authorization")?.replace(/^Bearer\s+/i,"");
  if (token !== AUTH_TOKEN) return res.status(401).json({ error: "Unauthorized" });
  next();
});

async function getBrowser() {
  if (!browserPromise) browserPromise = chromium.launch({ headless:true, args:["--no-sandbox","--disable-setuid-sandbox","--disable-dev-shm-usage"] })
    .catch(err => { browserPromise = undefined; throw err; });
  return browserPromise;
}

class BrowserSession {
  async page() {
    if (this.tab && !this.tab.isClosed()) return this.tab;
    const browser = await getBrowser();
    this.context = await browser.newContext({ viewport:{width:1440,height:900} });
    this.tab = await this.context.newPage();
    this.tab.setDefaultTimeout(15000);
    this.tab.setDefaultNavigationTimeout(30000);
    return this.tab;
  }
  async close() { await this.context?.close().catch(()=>{}); this.context=null; this.tab=null; }
}

const schema = {
  browser_navigate: z.object({url:z.string().url()}),
  browser_click: z.object({selector:z.string().min(1).max(2000)}),
  browser_type: z.object({selector:z.string().min(1).max(2000),text:z.string().max(10000),pressEnter:z.boolean().default(false)}),
  browser_scroll: z.object({deltaX:z.number().default(0),deltaY:z.number().default(600)}),
  browser_extract: z.object({selector:z.string().min(1).max(2000).optional()}),
  browser_screenshot: z.object({}),
  browser_play_youtube: z.object({query:z.string().min(1).max(500)})
};

const actions = {
  browser_navigate: async (s,{url}) => {
    const u=new URL(url); if(!["http:","https:"].includes(u.protocol)) throw new Error("Only HTTP(S) URLs are allowed.");
    const p=await s.page(); const response=await p.goto(u.href,{waitUntil:"domcontentloaded"});
    return {url:p.url(),title:await p.title(),status:response?.status()??null};
  },
  browser_click: async (s,{selector}) => { const p=await s.page(); await p.locator(selector).first().click(); return {clicked:selector,url:p.url(),title:await p.title()}; },
  browser_type: async (s,{selector,text,pressEnter=false}) => {
    const p=await s.page(); const el=p.locator(selector).first(); await el.fill(text); if(pressEnter) await el.press("Enter");
    return {typed:true,selector,pressedEnter:pressEnter,url:p.url()};
  },
  browser_scroll: async (s,{deltaX=0,deltaY=600}) => {
    const p=await s.page(); await p.evaluate(({x,y})=>window.scrollBy(x,y),{x:deltaX,y:deltaY});
    return {scrollPosition:await p.evaluate(()=>({x:scrollX,y:scrollY}))};
  },
  browser_extract: async (s,{selector}) => {
    const p=await s.page(); const root=selector?p.locator(selector).first():p.locator("body");
    if(selector) await root.waitFor({state:"visible"});
    const data=await root.evaluate(el=>{
      const visible=n=>{const c=getComputedStyle(n),r=n.getBoundingClientRect();return c.display!=="none"&&c.visibility!=="hidden"&&Number(c.opacity)!==0&&r.width>0&&r.height>0;};
      return {
        text:(el.innerText||el.textContent||"").replace(/\n{3,}/g,"\n\n").trim().slice(0,20000),
        links:[...el.querySelectorAll("a[href]")].filter(visible).slice(0,20).map(a=>({text:(a.innerText||a.getAttribute("aria-label")||"").trim().slice(0,300),url:a.href}))
      };
    });
    return {url:p.url(),title:await p.title(),...data};
  },
  browser_screenshot: async s => {
    const p=await s.page(); const b=await p.screenshot({type:"jpeg",quality:75,fullPage:false,animations:"disabled"});
    return {mimeType:"image/jpeg",encoding:"base64",data:b.toString("base64")};
  },
  browser_play_youtube: async (s,{query}) => {
    const p=await s.page(); await p.goto("https://www.youtube.com/results?search_query="+encodeURIComponent(query),{waitUntil:"domcontentloaded",timeout:45000});
    const first=p.locator("ytd-video-renderer a#video-title").first(); await first.waitFor({state:"visible",timeout:45000}); await first.click();
    await p.waitForURL(/youtube\.com\/watch/,{timeout:45000}); return {title:await p.title(),url:p.url()};
  }
};

function register(server,session) {
  for (const [name,shape] of Object.entries(schema)) {
    server.registerTool(name,{description:({
      browser_navigate:"Open a URL in the browser.",
      browser_click:"Click an element by Playwright selector.",
      browser_type:"Fill an element and optionally press Enter.",
      browser_scroll:"Scroll the current page.",
      browser_extract:"Return visible page text and the first 20 visible links.",
      browser_screenshot:"Return a base64-encoded JPEG screenshot.",
      browser_play_youtube:"Search YouTube and open the first video result."
    })[name],inputSchema:shape.shape},async args=>{
      const result=await actions[name](session,shape.parse(args));
      return {content:[{type:"text",text:JSON.stringify(result)}]};
    });
  }
}

app.get("/sse",async (_req,res)=>{
  const session=new BrowserSession();
  const server=new McpServer({name:"atlas-browser-mcp",version:"1.0.0"});
  register(server,session);
  const transport=new SSEServerTransport("/messages",res);
  sessions.set(transport.sessionId,{transport,session});
  transport.onclose=async()=>{sessions.delete(transport.sessionId);await session.close();};
  try { await server.connect(transport); }
  catch(err) { sessions.delete(transport.sessionId);await session.close();if(!res.headersSent)res.status(500).end("SSE connection failed");console.error(err); }
});

app.post("/messages",async(req,res)=>{
  const entry=sessions.get(String(req.query.sessionId||""));
  if(!entry) return res.status(400).json({error:"Unknown or expired sessionId"});
  try { await entry.transport.handlePostMessage(req,res); }
  catch(err) { console.error("MCP message error",err);if(!res.headersSent)res.status(500).json({error:"Message processing failed"}); }
});

app.post("/action",async(req,res)=>{
  const {action,params={},sessionId}=req.body||{};
  if(typeof action!=="string"||!schema[action]) return res.status(400).json({error:"Unknown action"});
  const key=typeof sessionId==="string"&&sessionId.length<128?sessionId:randomUUID();
  let session=fallbackSessions.get(key); const temporary=!session;
  if(!session){session=new BrowserSession();fallbackSessions.set(key,session);}
  try { res.json({sessionId:key,result:await actions[action](session,schema[action].parse(params))}); }
  catch(err) { res.status(400).json({error:err.message,sessionId:key}); }
  finally { if(temporary){fallbackSessions.delete(key);await session.close();} }
});

app.use((err,_req,res,_next)=>{console.error(err);res.status(500).json({error:"Internal server error"});});
const http=app.listen(PORT,"0.0.0.0",()=>console.log("Atlas Browser MCP listening on "+PORT));

async function shutdown(){
  http.close();
  for(const {session} of sessions.values()) await session.close();
  for(const session of fallbackSessions.values()) await session.close();
  sessions.clear();fallbackSessions.clear();
  if(browserPromise) await (await browserPromise).close().catch(()=>{});
  process.exit(0);
}
process.on("SIGINT",shutdown);process.on("SIGTERM",shutdown);
