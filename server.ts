import { createServer } from "node:http";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { readFileSync } from "node:fs";

const widget = readFileSync(new URL("./public/atlas-widget.html", import.meta.url), "utf8");
const RESOURCE_URI = "ui://atlas/browser-v1.html";

function cleanText(html: string) {
  return html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, " ").trim().slice(0, 14000);
}
function safeUrl(input: string) {
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only HTTP and HTTPS pages are supported.");
  if (url.username || url.password) throw new Error("URLs containing credentials are not allowed.");
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || host === "::1")
    throw new Error("Private and local network addresses are blocked.");
  return url;
}
async function searchWeb(query: string) {
  const endpoint = "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query);
  const response = await fetch(endpoint, { headers: { "User-Agent": "AtlasBrowser/0.1 (+https://github.com/gokulmaniraj2008-collab/atlas-browser)" }, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error("Search provider returned " + response.status);
  const html = await response.text();
  const results: {title:string;url:string;snippet:string}[] = [];
  const blocks = html.match(/<div class="result[^>]*>[\s\S]*?<\/div>\s*<\/div>/g) ?? [];
  for (const block of blocks) {
    const href = block.match(/class="result__a"[^>]*href="([^"]+)"/)?.[1];
    const title = block.match(/class="result__a"[^>]*>([\s\S]*?)<\/a>/)?.[1];
    const snippet = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/)?.[1] ?? "";
    if (!href || !title) continue;
    let url = href.replace(/&amp;/g,"&");
    try { if (url.startsWith("//duckduckgo.com/l/?")) url = new URL(url,"https://duckduckgo.com").searchParams.get("uddg") ?? url; } catch {}
    try { url = safeUrl(url).toString(); } catch { continue; }
    results.push({title:cleanText(title),url,snippet:cleanText(snippet)});
    if (results.length >= 8) break;
  }
  return results;
}
function createAtlasServer() {
  const server = new McpServer({name:"atlas-browser",version:"0.1.0"});
  registerAppResource(server,"atlas-browser-widget",RESOURCE_URI,{},async()=>({contents:[{uri:RESOURCE_URI,mimeType:RESOURCE_MIME_TYPE,text:widget}]}));
  registerAppTool(server,"search_web",{
    title:"Search the web",
    description:"Search public web pages and show ranked results in the Atlas Browser workspace. Use when the user wants to find websites or information online.",
    inputSchema:{query:z.string().min(2).max(300)},
    _meta:{ui:{resourceUri:RESOURCE_URI},"openai/widgetDescription":"Atlas Browser search results. Select a result to read its page."}
  },async({query})=>{
    try { const results=await searchWeb(query); return {content:[{type:"text",text:results.length?(`Found ${results.length} web results for “${query}”.`):"No results found."}],structuredContent:{mode:"search",query,results}}; }
    catch(e) { return {content:[{type:"text",text:e instanceof Error?e.message:"Search failed."}],isError:true}; }
  });
  registerAppTool(server,"open_page",{
    title:"Open a web page",
    description:"Fetch and extract readable text from a public HTTP or HTTPS webpage for viewing inside Atlas Browser. Does not execute page scripts or load arbitrary embedded sites.",
    inputSchema:{url:z.string().url()},
    _meta:{ui:{resourceUri:RESOURCE_URI},"openai/widgetDescription":"Readable webpage view inside Atlas Browser."}
  },async({url})=>{
    try {
      const target=safeUrl(url);
      const response=await fetch(target,{redirect:"follow",headers:{"User-Agent":"Mozilla/5.0 (compatible; AtlasBrowser/0.1)","Accept":"text/html,text/plain"},signal:AbortSignal.timeout(15000)});
      const finalUrl=safeUrl(response.url);
      if(!response.ok) throw new Error("Page returned HTTP "+response.status);
      const type=response.headers.get("content-type")??"";
      if(!type.includes("text/html")&&!type.includes("text/plain")) throw new Error("This page is not HTML or plain text.");
      const html=(await response.text()).slice(0,1_000_000);
      const title=html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]??finalUrl.hostname;
      return {content:[{type:"text",text:"Opened "+finalUrl.href}],structuredContent:{mode:"page",url:finalUrl.href,title:cleanText(title),text:cleanText(html)}};
    } catch(e) { return {content:[{type:"text",text:e instanceof Error?e.message:"Could not open page."}],isError:true}; }
  });
  return server;
}
const port=Number(process.env.PORT??8787);
const httpServer=createServer(async(req,res)=>{
  const url=new URL(req.url??"/","http://localhost");
  if(url.pathname==="/"&&req.method==="GET"){res.writeHead(200,{"content-type":"text/plain"}).end("Atlas Browser MCP server");return;}
  if(url.pathname==="/health"&&req.method==="GET"){res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({ok:true,name:"atlas-browser"}));return;}
  if(url.pathname==="/mcp"&&req.method==="OPTIONS"){res.writeHead(204,{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"POST, GET, OPTIONS","Access-Control-Allow-Headers":"content-type, mcp-session-id, mcp-protocol-version","Access-Control-Expose-Headers":"Mcp-Session-Id"}).end();return;}
  if(url.pathname==="/mcp"&&["POST","GET","DELETE"].includes(req.method??"")){
    res.setHeader("Access-Control-Allow-Origin","*");res.setHeader("Access-Control-Expose-Headers","Mcp-Session-Id");
    const server=createAtlasServer();const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    res.on("close",()=>{void transport.close();void server.close();});
    try{await server.connect(transport);await transport.handleRequest(req,res);}catch(error){console.error(error);if(!res.headersSent)res.writeHead(500).end("MCP request failed");}return;
  }
  res.writeHead(404).end("Not found");
});
httpServer.listen(port,()=>console.log(`Atlas Browser MCP listening on :${port}/mcp`));
