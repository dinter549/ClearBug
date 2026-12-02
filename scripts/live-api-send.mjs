// One confirmed live request through the real extension UI. No automatic retry.
// Invoke only after user approval of the exact payload SHA-256 given as argument.
import {createRequire} from 'node:module';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'evidence/live-api');
const [mode,approvedDigest]=process.argv.slice(2);
assert.ok(['questions','report'].includes(mode));assert.match(approvedDigest||'',/^[a-f0-9]{64}$/);
const canonical=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const approved=JSON.parse(await readFile(path.join(out,`${mode}-preview.json`),'utf8'));
assert.equal(canonical(approved),approvedDigest,'Approved file changed; new review required');
const session=JSON.parse(await readFile(path.join(out,'session.json'),'utf8'));
for(const f of session.sourceVersions)assert.equal(createHash('sha256').update(await readFile(path.join(root,f.path))).digest('hex'),f.sha256,`Product changed: ${f.path}`);
try{await readFile(path.join(out,`${mode}-send-attempt.json`));throw Error('A send was already attempted; no automatic retry permitted');}catch(e){if(e.code!=='ENOENT')throw e;}
const require=createRequire(import.meta.url);process.env.PLAYWRIGHT_BROWSERS_PATH||='/private/tmp/clearbug-browsers';
let pw;try{pw=require('playwright');}catch{pw=require('/Users/vladislavsotiev/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');}
const context=await pw.chromium.launchPersistentContext(path.join(root,'.local/live-api-profile'),{channel:'chromium',headless:true,acceptDownloads:true,viewport:{width:1280,height:950},args:[`--disable-extensions-except=${root}/extension`,`--load-extension=${root}/extension`]});
const save=(name,data)=>writeFile(path.join(out,name),JSON.stringify(data,null,2)+'\n');
let allowedPreview=null,sends=0;
try{
 await context.route('http://127.0.0.1:4318/api/send',async route=>{
  const body=route.request().postDataJSON();
  if(!allowedPreview||sends!==0||body.previewId!==allowedPreview||body.confirmed!==true)return route.abort('blockedbyclient');
  sends++;return route.continue();
 });
 const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:15000});assert.equal(new URL(worker.url()).hostname,session.extensionId);
 const page=await context.newPage();await page.goto(`chrome-extension://${session.extensionId}/editor.html?id=${session.reportId}`);
 await page.locator('#description').waitFor();
 const health=await page.evaluate(()=>fetch('http://127.0.0.1:4318/api/health').then(r=>r.json()));
 assert.equal(health.model,approved.model);assert.equal(health.keyConfigured,true);
 const pending=page.waitForResponse(r=>r.url()==='http://127.0.0.1:4318/api/preview'&&r.request().method()==='POST');
 await page.locator(mode==='questions'?'#questions':'#generate').click();const previewResponse=await pending;const preview=await previewResponse.json();assert.equal(previewResponse.status(),200);
 await page.locator('#preview').waitFor({state:'visible'});assert.deepEqual(JSON.parse(await page.locator('#payload').innerText()),approved,'UI payload differs from the approved payload');assert.equal(canonical(preview.payload),approvedDigest,'Recreated payload differs; no send');
 assert.equal(await page.locator('#consent').isChecked(),false);assert.equal(sends,0);
 const attempt={atUTC:new Date().toISOString(),mode,payloadSha256:approvedDigest,userConfirmation:'Explicit confirmation in the Codex conversation; exact payload match verified',previewId:preview.previewId};
 // Exclusive file also prevents duplicate spending after a process interruption.
 await writeFile(path.join(out,`${mode}-send-attempt.json`),JSON.stringify(attempt,null,2)+'\n',{flag:'wx'});
 allowedPreview=preview.previewId;
 await page.locator('#consent').check();
 const replyPromise=page.waitForResponse(r=>r.url()==='http://127.0.0.1:4318/api/send'&&r.request().method()==='POST',{timeout:90000});
 await page.locator('#send').click();const reply=await replyPromise;const body=await reply.json();
 await save(`${mode}-response.json`,{receivedAtUTC:new Date().toISOString(),httpStatus:reply.status(),body});
 await page.waitForFunction(()=>{const t=document.querySelector('#message').textContent;return t&&!t.includes('Ожидаем ответ модели');},{},{timeout:10000});
 await page.screenshot({path:path.join(out,`${mode}-response-editor.png`),fullPage:true});
 const after=await page.evaluate(()=>fetch('http://127.0.0.1:4318/api/health').then(r=>r.json()));await save(`${mode}-health-after.json`,after);
 const state=await page.evaluate(()=>chrome.runtime.sendMessage({type:'STATE'}));const report=state.data.reports[session.reportId];
 const {screenshot,...withoutImage}=report;await save(`${mode}-report-state.json`,{...withoutImage,screenshotPresent:!!screenshot});
 await save(`${mode}-send-result.json`,{atUTC:new Date().toISOString(),sends,httpStatus:reply.status(),uiMessage:await page.locator('#message').innerText(),payloadSha256:approvedDigest,manualStatus:report.manual.status});
 console.log(JSON.stringify({httpStatus:reply.status(),sends,response:body,uiMessage:await page.locator('#message').innerText()},null,2));
}finally{await context.close();}
