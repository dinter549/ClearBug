import {mkdir, writeFile, readFile} from 'node:fs/promises';
const endpoint='https://learn.microsoft.com/api/mcp';
const dir=new URL('../evidence/mcp/',import.meta.url);
await mkdir(dir,{recursive:true});
const records=process.argv.includes('--fetch')?JSON.parse(await readFile(new URL('transcript.json',dir),'utf8')):[]; let session; let counter=0;
async function rpc(method,params,notification=false){
 const request={jsonrpc:'2.0',...(notification?{}:{id:++counter}),method,params};
 const headers={'Content-Type':'application/json','Accept':'application/json, text/event-stream'};
 if(session) headers['Mcp-Session-Id']=session;
 if(method!=='initialize') headers['MCP-Protocol-Version']='2025-03-26';
 const response=await fetch(endpoint,{method:'POST',headers,body:JSON.stringify(request),signal:AbortSignal.timeout(45000)});
 session=response.headers.get('mcp-session-id')||session;
 const raw=await response.text();
 let parsed;
 try{ parsed=JSON.parse(raw); }catch{
  parsed=raw.split('\n').filter(l=>l.startsWith('data: ')).map(l=>{try{return JSON.parse(l.slice(6));}catch{return l.slice(6);}});
  if(parsed.length===1) parsed=parsed[0];
 }
 records.push({at:new Date().toISOString(),endpoint,request,status:response.status,response:parsed});
 await writeFile(new URL('transcript.json',dir),JSON.stringify(records,null,2));
 if(!response.ok||parsed?.error) throw new Error(`MCP ${method}: HTTP ${response.status} ${JSON.stringify(parsed?.error||{})}`);
 return parsed?.result;
}
await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'clearbug-evidence-client',version:'1.0.0'}});
await rpc('notifications/initialized',{},true);
const listing=await rpc('tools/list',{});
console.log('MCP tools:',listing.tools.map(t=>t.name).join(', '));
if(process.argv.includes('--search')){
 const tool=listing.tools.find(t=>t.name==='microsoft_docs_search');
 if(!tool) throw new Error('Search tool unavailable');
 const result=await rpc('tools/call',{name:tool.name,arguments:{query:'API key security do not expose client side environment variables server side CORS exact origin localhost'}});
 console.log('Search saved; isError:',Boolean(result.isError));
}
if(process.argv.includes('--fetch')){
 const result=await rpc('tools/call',{name:'microsoft_docs_fetch',arguments:{url:'https://learn.microsoft.com/en-us/aspnet/core/security/cors?view=aspnetcore-10.0'}});
 await writeFile(new URL('cors-document.md',dir),result.content.filter(c=>c.type==='text').map(c=>c.text).join('\n'));
 console.log('Official CORS document saved; isError:',Boolean(result.isError));
}
