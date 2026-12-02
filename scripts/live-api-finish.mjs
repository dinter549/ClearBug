// Finish the observed live report: explicit editor corrections, export, restart.
// No further model requests are permitted. Human result comes from chat, not AI.
import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'evidence/live-api');
const session=JSON.parse(await readFile(path.join(out,'session.json'),'utf8'));
const raw=JSON.parse(await readFile(path.join(out,'report-response.json'),'utf8'));assert.equal(raw.httpStatus,200);
for(const f of session.sourceVersions)assert.equal(createHash('sha256').update(await readFile(path.join(root,f.path))).digest('hex'),f.sha256);
const require=createRequire(import.meta.url);process.env.PLAYWRIGHT_BROWSERS_PATH||='/private/tmp/clearbug-browsers';
let pw;try{pw=require('playwright');}catch{pw=require('/Users/vladislavsotiev/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');}
const profile=path.join(root,'.local/live-api-profile');
const launch=()=>pw.chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,acceptDownloads:true,viewport:{width:1280,height:1200},args:[`--disable-extensions-except=${root}/extension`,`--load-extension=${root}/extension`]});
const save=(name,data)=>writeFile(path.join(out,name),JSON.stringify(data,null,2)+'\n');
const digest=data=>createHash('sha256').update(data).digest('hex');
let ctx=await launch(),blockedSends=0;
const guard=()=>ctx.route('http://127.0.0.1:4318/api/send',r=>{blockedSends++;return r.abort('blockedbyclient');});
const url=`chrome-extension://${session.extensionId}/editor.html?id=${session.reportId}`;
const getState=page=>page.evaluate(()=>chrome.runtime.sendMessage({type:'STATE'})).then(s=>s.data);
try{
 await guard();let page=await ctx.newPage();await page.goto(url);await page.locator('#claims textarea').first().waitFor();
 const original=(await getState(page)).reports[session.reportId];assert.equal(original.aiMeta.requestId,raw.body.requestId);
 const claimTitle=page.getByRole('textbox',{name:'Заголовок — правка',exact:true});
 const finalTitle='Trace Shop: итог 2500 ₽ вместо 2400 ₽ при количестве 2';
 await claimTitle.fill(finalTitle);
 assert.equal(await page.locator('#title').inputValue(),finalTitle);assert.equal(await page.locator('#reports .selected').innerText(),finalTitle);
 assert.ok((await page.locator('#markdown').textContent()).startsWith('# '+finalTitle+'\n'));
 const env=page.getByRole('textbox',{name:'Окружение — правка',exact:true});
 const oldEnvironment=raw.body.result.claims.find(c=>c.section==='environment').text;assert.ok(oldEnvironment.includes('размер окна'));
 const correctedEnvironment=oldEnvironment.replace('размер окна','размер области страницы (viewport)');
 assert.ok([oldEnvironment,correctedEnvironment].includes(await env.inputValue()));
 if(await env.inputValue()!==correctedEnvironment)await env.fill(correctedEnvironment);
 await page.locator('#repeated').check();await page.locator('#compared').check();
 // The user confirmed the observed result but not the browser environment match.
 assert.equal(await page.locator('#opened').isChecked(),false);
 await page.locator('#reproduction').selectOption('reproduced');
 const humanStatement='Проверил: количество 2, сумма 2500 ₽ вместо 2400 ₽';
 await page.locator('#repro-comment').fill('Со слов автора в чате: «'+humanStatement+'». Он открыл учебный сайт, обновил страницу и нажал «+» один раз. Совпадение его окружения с тестовым браузером отдельно не подтверждено. Дата отметки — время фиксации сообщения.');
 await page.locator('#save').click();await page.waitForFunction(()=>document.querySelector('#message').textContent==='Отчёт сохранён локально.');
 let saved=(await getState(page)).reports[session.reportId];assert.equal(saved.title,finalTitle);assert.equal(saved.titleEvidence.manual,true);assert.equal(saved.manual.status,'reproduced');assert.equal(saved.manual.opened,false);
 const envClaim=saved.claims.find(c=>c.section==='environment');assert.equal(envClaim.kind,'user');assert.equal(envClaim.text,correctedEnvironment);assert.ok(saved.edits.some(e=>e.id===envClaim.sourceIds[0]&&e.text===correctedEnvironment));
 await save('human-reproduction.json',{recordedAtUTC:new Date().toISOString(),reportedBy:'Сотиев Владислав Дмитриевич, сообщение пользователя в чате',statement:humanStatement,status:'reproduced according to the author',environmentMatch:'not confirmed',independentObservation:false});
 await save('editor-corrections.json',{atUTC:new Date().toISOString(),performedBy:'checking agent through the real editor',title:{before:raw.body.result.claims.find(c=>c.section==='title').text,after:finalTitle,sourceIds:saved.titleEvidence.sourceIds},environment:{before:oldEnvironment,after:correctedEnvironment,sourceIds:envClaim.sourceIds,reason:'LIVE-SEM-01: viewport is the page area, not the outer window'},rawResponsePreserved:true});
 const mdDownload=page.waitForEvent('download',{predicate:d=>d.suggestedFilename().endsWith('.md')});const pngDownload=page.waitForEvent('download',{predicate:d=>d.suggestedFilename().endsWith('.png')});await page.locator('#export').click();
 const md=await mdDownload,png=await pngDownload;const mdBytes=await readFile(await md.path()),pngBytes=await readFile(await png.path());
 const productionMD=await page.evaluate(async id=>{const {markdown}=await import('./model.mjs');const s=await chrome.storage.local.get('reports');return markdown(s.reports[id]);},session.reportId);
 assert.equal(mdBytes.toString('utf8'),productionMD);assert.equal(digest(pngBytes),digest(Buffer.from(saved.screenshot.dataUrl.split(',')[1],'base64')));
 assert.ok(productionMD.includes('2 400'));assert.ok(productionMD.includes('2 500'));assert.ok(productionMD.includes('Воспроизведено'));assert.ok(productionMD.includes('viewport'));assert.ok(productionMD.includes(saved.titleEvidence.sourceIds[0]));
 await writeFile(path.join(out,'ClearBug_Баг-репорт.md'),mdBytes);await writeFile(path.join(out,session.reportId+'.png'),pngBytes);
 // Export saves once more, legitimately updating updatedAt. Compare the state
 // after that save with the reopened state, not the earlier pre-export snapshot.
 saved=(await getState(page)).reports[session.reportId];
 await ctx.close();ctx=await launch();await guard();page=await ctx.newPage();await page.goto(url);await page.locator('#claims textarea').first().waitFor();
 const comparable=r=>{const {screenshot,...rest}=r;return {...rest,screenshotSha256:digest(screenshot.dataUrl)};};
 const reopened=await getState(page);assert.equal(reopened.active,null);assert.deepEqual(comparable(reopened.reports[session.reportId]),comparable(saved));assert.equal(await page.locator('#title').inputValue(),finalTitle);assert.equal(await page.locator('#reports .selected').innerText(),finalTitle);
 await page.screenshot({path:path.join(out,'finished-report-full.png'),fullPage:true});
 // Natural browser viewport showing the completed report, without altering CSS.
 await page.locator('#claims').evaluate(e=>e.closest('.card').scrollIntoView({block:'start'}));
 await page.screenshot({path:path.join(out,'finished-report.png')});
 const {screenshot,...withoutImage}=saved;await save('finished-report-state.json',{...withoutImage,screenshotPresent:true,screenshotSha256:digest(pngBytes)});
 const health=await page.evaluate(()=>fetch('http://127.0.0.1:4318/api/health').then(r=>r.json()));assert.equal(blockedSends,0);await save('health-final.json',health);
 await save('finish-checks.json',{atUTC:new Date().toISOString(),browser:ctx.browser().version(),node:process.version,reportId:session.reportId,titleAgreement:'passed',environmentCorrection:'passed with user source',markdownDownload:'passed: actual downloaded bytes match production export',pngDownload:'passed: actual downloaded bytes match locally stored screenshot',downloadNames:[md.suggestedFilename(),png.suggestedFilename()],fullBrowserRestart:'passed: complete saved report and screenshot unchanged; collection inactive',manualResult:'author reported reproduction; environment match not confirmed',additionalApiRequests:0,markdownSha256:digest(mdBytes),pngSha256:digest(pngBytes)});
 console.log(JSON.stringify({status:'FINISHED_REPORT_EXPORTED_AND_REOPENED',title:finalTitle,manualStatus:saved.manual.status,environmentMatch:'not confirmed'},null,2));
}finally{await ctx.close();}
