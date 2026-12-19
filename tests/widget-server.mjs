import http from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const widget = await readFile(resolve(here, "../public/atlas-widget.html"), "utf8");
const port = Number(process.env.PORT || 4179);
const shell = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><style>html,body{margin:0;background:#111;color:#fff}iframe{display:block;width:100%;height:780px;border:0}</style></head><body><iframe title="Atlas Browser" src="/widget"></iframe><pre id="host-log" style="display:none"></pre><script>
const log=document.querySelector('#host-log');
addEventListener('message',event=>{
  const m=event.data;if(!m||m.jsonrpc!=='2.0')return;
  if(m.method==='ui/notifications/initialized')return;
  if(m.id==null)return;
  if(m.method==='ui/initialize'){
    event.source.postMessage({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2026-01-26',hostInfo:{name:'Atlas test host',version:'1'},hostCapabilities:{}}},'*');return;
  }
  if(m.method==='tools/call'){
    const request=m.params||{};const name=request.name;const args=request.arguments||{};
    log.textContent+='\\n'+JSON.stringify({name,args});
    let result;
    if(name==='search_web'&&args.query==='__tool_error__')result={isError:true,content:[{type:'text',text:'Search provider is unavailable'}]};
    else if(name==='search_web')result={structuredContent:{mode:'search',query:args.query,results:[{title:'Example Article',url:'https://example.com/article',snippet:'A test description.'}]},content:[{type:'text',text:'1 result'}]};
    else if(name==='open_page')result={structuredContent:{mode:'page',url:args.url,title:'Example Article',text:'Sample readable article text.',links:[{title:'Next page',url:'https://example.com/next'}]},content:[{type:'text',text:'Opened '+args.url}]};
    else if(name==='get_screenshot')result={structuredContent:{mode:'screenshot',url:args.url,title:'Example Article',screenshot:'',pageText:'Sample'},content:[{type:'text',text:'Screenshot fixture'}]};
    else result={isError:true,content:[{type:'text',text:'Unknown test tool'}]};
    event.source.postMessage({jsonrpc:'2.0',id:m.id,result},'*');
  }
});
</script></body></html>`;
http.createServer((req,res)=>{
  if(req.url==='/widget'){res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});res.end(widget);return;}
  res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});res.end(shell);
}).listen(port,'127.0.0.1',()=>console.log(`Atlas widget test host on http://127.0.0.1:${port}`));
