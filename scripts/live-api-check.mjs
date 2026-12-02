// Staged live check. This command ONLY prepares a preview; it cannot send it.
// Credentials stay in the already-running local server. No HAR/header capture.
import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {createHash} from 'node:crypto';
import path from 'node:path';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..');
const out=path.join(root,'evidence/live-api');
const profile=path.join(root,'.local/live-api-profile');
await mkdir(out,{recursive:true});await mkdir(profile,{recursive:true});
const configuredId=parseEnv(await readFile(path.join(root,'.env'),'utf8')).CLEARBUG_EXTENSION_ID;
assert.match(configuredId||'',/^[a-p]{32}$/,'Configure extension ID locally first');
const require=createRequire(import.meta.url);
process.env.PLAYWRIGHT_BROWSERS_PATH||='/private/tmp/clearbug-browsers';
let pw;try{pw=require('playwright');}catch{pw=require('/Users/vladislavsotiev/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');}
const context=await pw.chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,acceptDownloads:true,viewport:{width:1280,height:950},args:['--enable-unsafe-extension-debugging',`--disable-extensions-except=${root}/extension`,`--load-extension=${root}/extension`]});
const save=(name,value)=>writeFile(path.join(out,name),JSON.stringify(value,null,2)+'\n');
let attemptedSends=0;
try{
 await context.route('http://127.0.0.1:4318/api/send',route=>{attemptedSends++;return route.abort('blockedbyclient');});
 const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:15000});
 const extensionId=new URL(worker.url()).hostname;
 assert.equal(extensionId,configuredId,'Test browser extension ID differs from local configuration; do not silently change .env');
 const base=`chrome-extension://${extensionId}`;
 const control=await context.newPage();await control.goto(base+'/popup.html');
 const msg=(type,extra={})=>control.evaluate(async({type,extra})=>{const r=await chrome.runtime.sendMessage({type,...extra});if(!r.ok)throw Error(r.error);return r.data;},{type,extra});
 const health=await control.evaluate(()=>fetch('http://127.0.0.1:4318/api/health').then(r=>r.json()));
 // Chrome can omit Origin on the permission-granted GET health request.
 // ID equality is checked above; the real POST preview verifies exact Origin.
 assert.equal(health.keyConfigured,true);assert.equal(health.extensionConfigured,true);assert.equal(health.model,'gpt-6.1-terra');
 let session;
 try{session=JSON.parse(await readFile(path.join(out,'session.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 if(!session){
  const demo=await context.newPage();await demo.goto('http://127.0.0.1:4318/demo/');
  const before={quantity:await demo.locator('#quantity').innerText(),total:await demo.locator('#total').innerText(),price:await demo.locator('.price').innerText()};
  assert.equal(before.quantity,'1');assert.match(before.total,/1\s?200/);
  const tab=await control.evaluate(async()=>{return(await chrome.tabs.query({})).find(t=>t.url==='http://127.0.0.1:4318/demo/');});assert.ok(tab);
  await demo.bringToFront();const cdp=await context.browser().newBrowserCDPSession();
  const targets=await cdp.send('Target.getTargets',{filter:[{type:'tab'}]});const target=targets.targetInfos.find(t=>t.url===demo.url());assert.ok(target);
  await cdp.send('Extensions.triggerAction',{id:extensionId,targetId:target.targetId});
  await new Promise(resolve=>setTimeout(resolve,200));
  const popup=context.pages().find(p=>p!==control&&p.url()===base+'/popup.html');
  let report;
  if(popup){await popup.locator('#start').click();await new Promise(resolve=>setTimeout(resolve,200));const s=await msg('STATE');report=s.reports[s.lastReportId];await popup.close();}
  else report=await msg('START',{tabId:tab.id});
  await demo.locator('#plus').click();await new Promise(resolve=>setTimeout(resolve,200));await msg('STOP');
  const observed={quantity:await demo.locator('#quantity').innerText(),total:await demo.locator('#total').innerText(),price:await demo.locator('.price').innerText()};
  assert.equal(observed.quantity,'2');assert.match(observed.total,/2\s?500/);
  await demo.bringToFront();await msg('CAPTURE',{reportId:report.id,tabId:tab.id});
  const captured=(await msg('STATE')).reports[report.id];assert.equal(captured.events.filter(e=>e.type==='click').length,1);assert.ok(captured.screenshot);
  await writeFile(path.join(out,'demo-local.png'),Buffer.from(captured.screenshot.dataUrl.split(',')[1],'base64'));
  await demo.screenshot({path:path.join(out,'demo-observed.png'),fullPage:true});
  const sourceManifest=JSON.parse(await readFile(path.join(root,'evidence/qa-source-versions.json'),'utf8'));
  const sources=[];
  for(const item of sourceManifest.files.filter(x=>/^(extension|server|demo)\//.test(x.path))){const hash=createHash('sha256').update(await readFile(path.join(root,item.path))).digest('hex');assert.equal(hash,item.sha256,`Product changed since browser regression: ${item.path}`);sources.push({...item});}
  session={startedAtUTC:new Date().toISOString(),browser:context.browser().version(),node:process.version,extensionId,reportId:report.id,before,observed,manualReproduction:'not checked by human',sourceVersions:sources};
  await save('session.json',session);await save('health-before.json',health);
  await control.goto(base+`/editor.html?id=${report.id}`);
  await control.locator('#description').fill('Учебный прогон, выполняемый проверяющим агентом. На странице Trace Shop после одного нажатия «+» количество изменилось с 1 на 2, а итоговая сумма выглядит неверной.');
  await control.locator('#actual').fill(`Наблюдение проверяющего агента: количество ${observed.quantity}, итог ${observed.total}, цена за штуку ${observed.price}.`);
  await control.locator('#events input').first().fill('Проверяющий агент нажал «+» рядом с количеством один раз.');
  await control.locator('#save').click();await control.waitForFunction(()=>document.querySelector('#message').textContent==='Отчёт сохранён локально.');
 }else{
  const s=await msg('STATE');assert.ok(s.reports[session.reportId],'Saved live-test report missing; stop rather than invent a replacement');
  await control.goto(base+`/editor.html?id=${session.reportId}`);
 }
 const responsePromise=control.waitForResponse(r=>r.url()==='http://127.0.0.1:4318/api/preview'&&r.request().method()==='POST');
 await control.locator('#questions').click();const response=await responsePromise;const preview=await response.json();assert.equal(response.status(),200);
 await control.locator('#preview').waitFor({state:'visible'});
 const payloadText=await control.locator('#payload').innerText();assert.deepEqual(JSON.parse(payloadText),preview.payload);assert.equal(await control.locator('#consent').isChecked(),false);assert.equal(await control.locator('#send').isDisabled(),true);
 assert.ok(!payloadText.includes('data:image'));assert.ok(!/\bsk-(?:proj-)?[a-zA-Z0-9_-]{12,}/.test(payloadText));assert.equal(attemptedSends,0);
 const digest=createHash('sha256').update(JSON.stringify(preview.payload)).digest('hex');
 await save('questions-preview.json',preview.payload);
 await save('questions-preview-meta.json',{preparedAtUTC:new Date().toISOString(),previewId:preview.previewId,expiresAt:preview.expiresAt,sha256:digest,confirmed:false,sent:false});
 await control.screenshot({path:path.join(out,'questions-preview.png'),fullPage:true});
 const input=JSON.parse(preview.payload.input);
 const readable=['# Первый запрос ClearBug — только предварительный просмотр','',`Модель: ${preview.payload.model}. Режим: ${input.mode}.`, `Выход: до ${preview.payload.max_output_tokens} токенов.`,`SHA-256 полного payload: ${digest}.`,'','Скриншот не отправляется. Полный точный запрос: questions-preview.json. Согласие и отправка ещё не выполнены.','','## Инструкция модели','',preview.payload.instructions,'','## Передаваемые источники','',...input.sources.flatMap(s=>[`### ${s.id} (${s.kind})`,s.text,'']),'## Параметры ответа','',`store: ${preview.payload.store}; reasoning: ${JSON.stringify(preview.payload.reasoning)}; формат: строгий JSON по схеме в полном payload.`,''];
 await writeFile(path.join(out,'questions-preview.md'),readable.join('\n'));
 console.log(JSON.stringify({status:'PREVIEW_ONLY_NOT_SENT',reportId:session.reportId,browser:session.browser,payloadSha256:digest,observed:session.observed,previewFile:'evidence/live-api/questions-preview.json'},null,2));
}finally{await context.close();}
