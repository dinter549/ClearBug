// Prepare the second exact payload only. Sending is blocked until separate consent.
import {createRequire} from 'node:module';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'evidence/live-api');
const session=JSON.parse(await readFile(path.join(out,'session.json'),'utf8'));
const first=JSON.parse(await readFile(path.join(out,'questions-response.json'),'utf8'));
assert.equal(first.httpStatus,200);assert.equal(first.body.result.questions.length,1);
assert.equal(first.body.result.questions[0].text,'Какой итог вы ожидали после изменения количества на 2?','Question changed; answer requires review');
for(const f of session.sourceVersions)assert.equal(createHash('sha256').update(await readFile(path.join(root,f.path))).digest('hex'),f.sha256);
assert.ok((await readFile(path.join(root,'demo/index.html'),'utf8')).includes('Ожидание: 2 × 1 200 = 2 400 ₽.'));
const require=createRequire(import.meta.url);process.env.PLAYWRIGHT_BROWSERS_PATH||='/private/tmp/clearbug-browsers';
let pw;try{pw=require('playwright');}catch{pw=require('/Users/vladislavsotiev/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');}
const ctx=await pw.chromium.launchPersistentContext(path.join(root,'.local/live-api-profile'),{channel:'chromium',headless:true,viewport:{width:1280,height:950},args:[`--disable-extensions-except=${root}/extension`,`--load-extension=${root}/extension`]});
const save=(name,data)=>writeFile(path.join(out,name),JSON.stringify(data,null,2)+'\n');
let attemptedSends=0;
try{
 await ctx.route('http://127.0.0.1:4318/api/send',r=>{attemptedSends++;return r.abort('blockedbyclient');});
 const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:15000});assert.equal(new URL(worker.url()).hostname,session.extensionId);
 const page=await ctx.newPage();await page.goto(`chrome-extension://${session.extensionId}/editor.html?id=${session.reportId}`);
 const answer='Ожидаемый итог по сценарию учебного стенда — 2 400 ₽: два товара по 1 200 ₽. Ответ внесён проверяющим агентом на основании показанного сценария; причина дефекта и повторяемость пока неизвестны.';
 await page.locator('#answers textarea').waitFor();assert.equal(await page.locator('#answers textarea').count(),1);await page.locator('#answers textarea').fill(answer);
 await page.locator('#save').click();await page.waitForFunction(()=>document.querySelector('#message').textContent==='Отчёт сохранён локально.');
 const responsePromise=page.waitForResponse(r=>r.url()==='http://127.0.0.1:4318/api/preview'&&r.request().method()==='POST');await page.locator('#generate').click();const response=await responsePromise;const preview=await response.json();assert.equal(response.status(),200);
 await page.locator('#preview').waitFor({state:'visible'});const text=await page.locator('#payload').innerText();assert.deepEqual(JSON.parse(text),preview.payload);assert.equal(await page.locator('#consent').isChecked(),false);assert.equal(await page.locator('#send').isDisabled(),true);assert.equal(attemptedSends,0);assert.ok(!text.includes('data:image'));
 const input=JSON.parse(preview.payload.input);assert.equal(input.mode,'report');const digest=createHash('sha256').update(JSON.stringify(preview.payload)).digest('hex');
 await save('report-preview.json',preview.payload);await save('report-preview-meta.json',{preparedAtUTC:new Date().toISOString(),previewId:preview.previewId,expiresAt:preview.expiresAt,sha256:digest,confirmed:false,sent:false});
 await save('answer-provenance.json',{question:first.body.result.questions[0].text,answer,enteredBy:'checking agent',source:'demo/index.html; documented expected result displayed by the teaching site',humanReproduction:'not checked'});
 await page.screenshot({path:path.join(out,'report-preview.png'),fullPage:true});
 const readable=['# Второй запрос ClearBug — составление отчёта','',`Модель: ${preview.payload.model}. Режим: ${input.mode}.`,`Выход: до ${preview.payload.max_output_tokens} токенов.`,`SHA-256 полного payload: ${digest}.`,'','Скриншот не отправляется. Полный точный запрос: report-preview.json. Согласие и отправка второго запроса ещё не выполнены.','','## Инструкция модели','',preview.payload.instructions,'','## Передаваемые источники','',...input.sources.flatMap(s=>[`### ${s.id} (${s.kind})`,s.text,'']),'## Параметры ответа','',`store: ${preview.payload.store}; reasoning: ${JSON.stringify(preview.payload.reasoning)}; формат: строгий JSON по схеме в полном payload.`,''];
 await writeFile(path.join(out,'report-preview.md'),readable.join('\n'));
 const h=await page.evaluate(()=>fetch('http://127.0.0.1:4318/api/health').then(r=>r.json()));await save('report-preview-health.json',h);
 console.log(JSON.stringify({status:'SECOND_PREVIEW_ONLY_NOT_SENT',sha256:digest},null,2));
}finally{await ctx.close();}
