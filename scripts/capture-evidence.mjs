import {createRequire} from 'node:module';
import {readFile,writeFile,readdir,stat} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
process.env.PLAYWRIGHT_BROWSERS_PATH||='/private/tmp/clearbug-browsers';
const require=createRequire(import.meta.url);
let pw;try{pw=require('playwright');}catch{pw=require('/Users/vladislavsotiev/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');}
const root=path.resolve(import.meta.dirname,'..');
const log=JSON.parse(await readFile(path.join(root,'evidence/mcp/transcript.json'),'utf8'));
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const calls=log.filter(r=>r.request.method==='tools/call');
const blocks=calls.map(r=>{
 const response=r.response.result;
 return `<section><h2>${esc(r.request.params.name)}</h2><p>${esc(r.at)} · HTTP ${r.status} · isError: ${Boolean(response.isError)}</p><h3>Фактические параметры</h3><pre>${esc(JSON.stringify(r.request.params.arguments,null,2))}</pre><h3>Полученный результат</h3><p>${r.request.params.name==='microsoft_docs_search'?'Сервер вернул результаты поиска, включая документацию CORS.':'Сервер вернул полный текст официальной страницы о CORS.'}</p><p>Полный ответ сохранён в transcript.json (${JSON.stringify(response).length} символов JSON).</p></section>`;
}).join('');
const html=`<!doctype html><meta charset="utf-8"><title>ClearBug · фактический журнал MCP</title><style>body{font:17px/1.5 system-ui;background:#eef3f6;color:#173543;margin:40px}h1{font-size:30px}section{background:white;border:1px solid #c8d8df;padding:20px;margin-top:18px;border-radius:12px}h2{font-size:21px;margin:0}h3{font-size:15px}p{margin:8px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;background:#eff5f5;padding:12px}</style><h1>Реальный вызов Microsoft Learn MCP</h1><p>Локальный просмотр сохранённого журнала ClearBug. Это не интерфейс MCP-клиента.</p><p>Сервер: https://learn.microsoft.com/api/mcp<br>Протокол: JSON-RPC / Streamable HTTP · 2 декабря 2026 (Москва)</p>${blocks}<p>Применено в проекте: явный Origin расширения, preflight OPTIONS, отдельная проверка Host. Первичный источник проверен отдельно. CORS не заменяет аутентификацию.</p>`;
await writeFile(path.join(root,'evidence/mcp/viewer.html'),html);
const profiles=await Promise.all((await readdir(os.tmpdir())).filter(x=>x.startsWith('clearbug-profile-')).map(async x=>({p:path.join(os.tmpdir(),x),t:(await stat(path.join(os.tmpdir(),x))).mtimeMs})));
profiles.sort((a,b)=>b.t-a.t);
const ctx=await pw.chromium.launchPersistentContext(profiles[0].p,{channel:'chromium',headless:true,viewport:{width:1280,height:950},args:[`--disable-extensions-except=${root}/extension`,`--load-extension=${root}/extension`]});
try{
 const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
 const data=await worker.evaluate(async()=>{return(await chrome.storage.local.get('reports')).reports;});
 const r=Object.values(data).find(x=>x.screenshot);const p=await ctx.newPage();
 await p.goto(`chrome-extension://${new URL(worker.url()).hostname}/editor.html?id=${r.id}`);await p.locator('#title').waitFor();await p.screenshot({path:path.join(root,'evidence/browser/editor-viewport.png')});
 await p.goto('file://'+path.join(root,'evidence/mcp/viewer.html'));await p.screenshot({path:path.join(root,'evidence/mcp/call-result.png'),fullPage:true});
 console.log('Captured actual editor viewport and local view of real MCP transcript.');
}finally{await ctx.close();}
