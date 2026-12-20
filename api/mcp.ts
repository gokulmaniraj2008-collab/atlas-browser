import type { VercelRequest, VercelResponse } from "@vercel/node";
import { readFileSync } from "node:fs";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { getRemoteScreenshot } from "./browser.js";
import { fetchReadablePage } from "./page.js";
import { registerBrowserTools } from "./browserTools.js";

const html = readFileSync(new URL("../public/atlas-widget.html", import.meta.url), "utf8");
const uri = "ui://atlas/browser-v1.html";
const strip = (s:string) => s.replace(/<script[\s\S]*?<\/script>/gi," ").replace(/<style[\s\S]*?<\/style>/gi," ").replace(/<[^>]+>/g," ").replace(/&nbsp;/g," ").replace(/&amp;/g,"&").replace(/\s+/g," ").trim().slice(0,12000);
function publicUrl(value:string){const u=new URL(value);if(!["http:","https:"].includes(u.protocol)||u.username||u.password)throw new Error("Only public HTTP/HTTPS URLs are supported.");const h=u.hostname.toLowerCase();if(h==="localhost"||h.endsWith(".localhost")||h.endsWith(".local")||/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h))throw new Error("Private/local addresses are blocked.");return u;}
function uniqueResults(results:any[]){const seen=new Set<string>();const clean:any[]=[];for(const item of results){try{const url=publicUrl(String(item.url)).toString();const key=new URL(url);key.hash="";const normalized=key.toString();if(seen.has(normalized)||!String(item.title??"").trim())continue;seen.add(normalized);clean.push({title:String(item.title).trim().slice(0,300),url,snippet:String(item.snippet??"").trim().slice(0,1200)});if(clean.length>=8)break;}catch{/* Ignore invalid provider rows. */}}return clean;}
export async function authenticateMcp(req: VercelRequest, fetchImpl: typeof fetch = fetch): Promise<string> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) throw new Error("Atlas MCP authentication is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY.");
  let base: URL;
  try { base = new URL(supabaseUrl); } catch { throw new Error("SUPABASE_URL must be a valid HTTPS URL."); }
  if (base.protocol !== "https:") throw new Error("SUPABASE_URL must use HTTPS.");
  const header = req.headers.authorization || "";
  const match = /^Bearer\\s+(.+)$/i.exec(header);
  if (!match || match[1].length > 8192) throw new Error("Sign in to Atlas Browser and provide a Supabase access token.");
  const response = await fetchImpl(new URL("/auth/v1/user", base), {
    headers: { apikey: anonKey, Authorization: `Bearer ${match[1]}` },
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Atlas MCP login is invalid or expired. Sign in again.");
  const user = await response.json() as { id?: string };
  if (!user.id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(user.id)) {
    throw new Error("Supabase returned an invalid Atlas user identity.");
  }
  return `atlas_${user.id}`;
}

function makeServer(clientKey:string){const s=new McpServer({name:"atlas-browser",version:"0.1.0"});registerAppResource(s,"atlas-widget",uri,{},async()=>({contents:[{uri,mimeType:RESOURCE_MIME_TYPE,text:html}]}));
registerAppTool(s,"search_web",{title:"Search the web",description:"Search with Tavily when TAVILY_API_KEY is configured; otherwise use Bing RSS, with DuckDuckGo as a fallback.",inputSchema:{query:z.string().min(2).max(300)},_meta:{ui:{resourceUri:uri},"openai/widgetDescription":"Atlas Browser live web search results."}},async({query})=>{try{const key=process.env.TAVILY_API_KEY;if(key){try{const r=await fetch("https://api.tavily.com/search",{method:"POST",headers:{"Authorization":"Bearer "+key,"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify({query,search_depth:"basic",max_results:8,include_answer:false,include_raw_content:false}),signal:AbortSignal.timeout(15000)});if(!r.ok)throw new Error("Tavily search failed with HTTP "+r.status+". Check TAVILY_API_KEY and account quota.");const data:any=await r.json();const results=(data.results??[]).map((x:any)=>({title:String(x.title??""),url:String(x.url??""),snippet:String(x.content??""),score:x.score})).filter((x:any)=>{try{publicUrl(x.url);return !!x.title;}catch{return false;}});return{content:[{type:"text",text:"Found "+results.length+" live web results using Tavily for "+query+"."}],structuredContent:{mode:"search",provider:"Tavily",query,results:uniqueResults(results)}};}catch{/* Fall through to Bing RSS and DuckDuckGo when Tavily is unavailable. */}}let results:any[]=[];let provider="Bing RSS";const youtubeIntent=/youtube|tamil songs|play.*song/i.test(query);if(youtubeIntent){try{const u=new URL("https://www.youtube.com/feeds/videos.xml");u.searchParams.set("search_query",query.replace(/site:youtube\.com/gi,"").trim());const response=await fetch(u,{headers:{"User-Agent":"Mozilla/5.0 (compatible; AtlasBrowser/0.1)","Accept":"application/atom+xml,application/xml,text/xml"},signal:AbortSignal.timeout(12000)});if(!response.ok)throw new Error("YouTube feed HTTP "+response.status);const xml=await response.text();const entries=xml.match(/<entry>[\s\S]*?<\/entry>/gi)??[];for(const entry of entries){const title=entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];const videoId=entry.match(/<yt:videoId[^>]*>([\s\S]*?)<\/yt:videoId>/i)?.[1];const author=entry.match(/<name[^>]*>([\s\S]*?)<\/name>/i)?.[1]??"YouTube";if(!title||!videoId)continue;const id=strip(videoId);if(!/^[A-Za-z0-9_-]{11}$/.test(id))continue;results.push({title:strip(title),url:"https://www.youtube.com/watch?v="+id,snippet:"Video by "+strip(author)+" · YouTube"});if(results.length>=12)break;}if(!results.length)throw new Error("YouTube returned no matching video feed entries.");provider="YouTube";}catch{results=[];}}if(!results.length){try{const u=new URL("https://www.bing.com/search");u.searchParams.set("format","rss");u.searchParams.set("q",youtubeIntent?query.replace(/site:youtube\.com/gi,"").trim()+" site:youtube.com/watch":query);const r=await fetch(u,{headers:{"User-Agent":"Mozilla/5.0 (compatible; AtlasBrowser/0.1)","Accept":"application/rss+xml, application/xml, text/xml"},signal:AbortSignal.timeout(12000)});if(!r.ok)throw new Error("Bing RSS HTTP "+r.status);const xml=await r.text();const items=xml.match(/<item>[\s\S]*?<\/item>/gi)??[];for(const item of items){const title=item.match(/<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>|<title>([\s\S]*?)<\/title>/i);const link=item.match(/<link>([\s\S]*?)<\/link>/i);const desc=item.match(/<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>|<description>([\s\S]*?)<\/description>/i);if(!title||!link)continue;const url=link[1].trim();try{const parsed=publicUrl(url);if(youtubeIntent&&!(parsed.hostname==="youtube.com"||parsed.hostname.endsWith(".youtube.com")||parsed.hostname==="youtu.be") )continue;if(youtubeIntent&&!(/\/watch|youtu\.be\//.test(parsed.pathname)))continue;}catch{continue;}results.push({title:strip(title[1]??title[2]??""),url,snippet:strip(desc?.[1]??desc?.[2]??"")});if(results.length>=8)break;}if(!results.length)throw new Error("Bing returned no parseable results.");}catch{provider="DuckDuckGo";try{const r=await fetch("https://html.duckduckgo.com/html/?q="+encodeURIComponent(query),{headers:{"User-Agent":"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36","Accept":"text/html,application/xhtml+xml"},signal:AbortSignal.timeout(8000)});if(!r.ok)throw new Error("DuckDuckGo HTTP "+r.status);const body=await r.text();const blocks=body.match(/<div class="result[^>]*>[\s\S]*?<\/div>\s*<\/div>/g)??[];for(const b of blocks){const href=b.match(/class="result__a"[^>]*href="([^"]+)"/)?.[1];const title=b.match(/class="result__a"[^>]*>([\s\S]*?)<\/a>/)?.[1];const snippet=b.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/)?.[1]??"";if(!href||!title)continue;let link=href.replace(/&amp;/g,"&");try{if(link.startsWith("//duckduckgo.com/l/"))link=new URL(link,"https://duckduckgo.com").searchParams.get("uddg")??link;link=publicUrl(link).toString();const parsed=new URL(link);if(youtubeIntent&&!(parsed.hostname==="youtube.com"||parsed.hostname.endsWith(".youtube.com")||parsed.hostname==="youtu.be"))continue;if(youtubeIntent&&!(/\/watch|youtu\.be\//.test(parsed.pathname)))continue;}catch{continue;}results.push({title:strip(title),url:link,snippet:strip(snippet)});if(results.length>=8)break;}}catch{throw new Error("Live search providers unavailable (Tavily, Bing RSS and DuckDuckGo failed).");}}}results=uniqueResults(results);return{content:[{type:"text",text:"Found "+results.length+" results using "+provider+" for "+query+"."}],structuredContent:{mode:"search",provider,query,results}};}catch(e){return{content:[{type:"text",text:e instanceof Error?e.message:"Search failed"}],isError:true};}});
registerAppTool(s,"open_page",{title:"Open a web page",description:"Fetch readable text from public HTML or plain-text pages; validate every redirect, cap responses at 800 KB, extract safe links, and never execute page scripts.",inputSchema:{url:z.string().url()},_meta:{ui:{resourceUri:uri},"openai/widgetDescription":"Readable page view inside Atlas Browser."}},async({url})=>{try{const page=await fetchReadablePage(url);return{content:[{type:"text",text:"Opened "+page.url}],structuredContent:{mode:"page",...page}};}catch(e){return{content:[{type:"text",text:e instanceof Error?e.message:"Could not open page"}],isError:true};}});registerAppTool(s,"get_screenshot",{title:"Capture webpage screenshot",description:"Open a public URL in a temporary browser session managed by the Render local-Chromium session manager, return a screenshot, and close the temporary session.",inputSchema:{url:z.string().url()},_meta:{ui:{resourceUri:uri},"openai/widgetDescription":"Live screenshot from an isolated browser session."}},async({url})=>{try{const result=await getRemoteScreenshot(url,clientKey);return{content:[{type:"text",text:"Captured screenshot of "+result.title+" at "+result.url+". Page text preview: "+result.pageText.slice(0,1200)},{type:"image",data:result.screenshot,mimeType:"image/jpeg"}],structuredContent:{mode:"screenshot",url:result.url,title:result.title,screenshot:result.screenshot,pageText:result.pageText}};}catch(e){return{content:[{type:"text",text:e instanceof Error?e.message:"Screenshot capture failed"}],isError:true};}});registerBrowserTools(s,clientKey);return s;}
export default async function handler(req:VercelRequest,res:VercelResponse){
  res.setHeader("Access-Control-Allow-Origin","*");
  res.setHeader("Access-Control-Allow-Headers","authorization,content-type,mcp-session-id,mcp-protocol-version");
  res.setHeader("Access-Control-Expose-Headers","Mcp-Session-Id");
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Vary","Origin");
  if(req.method==="OPTIONS"){res.status(204).end();return;}
  if(req.method==="GET"){res.setHeader("Allow","POST, OPTIONS");res.status(405).end("Server-initiated SSE streams are not enabled on this stateless MCP endpoint.");return;}
  if(req.method!=="POST"){res.setHeader("Allow","POST, OPTIONS");res.status(405).end("Method not allowed");return;}
  let server: McpServer | undefined;
  let transport: StreamableHTTPServerTransport | undefined;
  try {
    const clientKey = await authenticateMcp(req);
    server = makeServer(clientKey);
    transport = new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    await server.connect(transport);
    await transport.handleRequest(req,res,req.body);
  } catch(e) {
    const message = e instanceof Error ? e.message : "MCP request failed";
    const status = /sign in|login is invalid|access token|identity/i.test(message) ? 401 :
      /not configured|SUPABASE_URL/i.test(message) ? 503 : 500;
    if(!res.headersSent) res.status(status).json({error:message});
  } finally {
    if(transport) await transport.close().catch(()=>undefined);
    if(server) await server.close().catch(()=>undefined);
  }
}
