// Real browser integration checks. No OpenAI key is loaded or request sent.
import {createRequire} from 'node:module';
import {mkdir,writeFile,mkdtemp,readFile,readdir,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {loadConfig} from '../server/config.mjs';
import {createApp} from '../server/app.mjs';
const require=createRequire(import.meta.url);
process.env.PLAYWRIGHT_BROWSERS_PATH ||= '/private/tmp/clearbug-browsers';
let playwright;
try{playwright=require(process.env.CLEARBUG_PLAYWRIGHT_PATH||'playwright');}catch{playwright=require('/Users/vladislavsotiev/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');}
const {chromium}=playwright;
const root=path.resolve(import.meta.dirname,'..');
const out=path.join(root,'evidence/draft-fix/browser');await mkdir(out,{recursive:true});
const startedAtUTC=new Date().toISOString();
async function sourceVersions(){const files=[];for(const folder of ['extension','server','demo','tests','scripts'])for(const name of (await readdir(path.join(root,folder))).sort()){if(!/\.(?:mjs|js|json|html|css)$/.test(name))continue;const file=`${folder}/${name}`;files.push({path:file,sha256:createHash('sha256').update(await readFile(path.join(root,file))).digest('hex')});}return files;}
const checkedSources=await sourceVersions();
const profile=await mkdtemp(path.join(os.tmpdir(),'clearbug-profile-'));
const temp=await mkdtemp(path.join(os.tmpdir(),'clearbug-server-'));
const results=[];let context,server,control,base,version;let mockCalls=0,allowMock=false,releaseMock=null,delayMock=false;
async function launch(){
 const browser=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,acceptDownloads:true,downloadsPath:path.join(out,'downloads'),viewport:{width:1280,height:950},args:['--enable-unsafe-extension-debugging',`--disable-extensions-except=${root}/extension`,`--load-extension=${root}/extension`]});
 // Keep the extension unchanged and route only this profile to a disposable server.
 await browser.route('http://127.0.0.1:4318/**',async route=>{
  try{
   if(!server?.listening) return await route.abort();
   const url=new URL(route.request().url());
   url.port=String(server.address().port);
   const response=await route.fetch({url:url.href,maxRedirects:0});
   await route.fulfill({response});
  }catch{await route.abort().catch(()=>{});}
 });
 return browser;
}
async function check(id,description,fn){try{const detail=await fn();results.push({id,description,status:'passed',detail:detail||null});console.log('PASS',id,description);}catch(e){results.push({id,description,status:'failed',error:e.message});console.log('FAIL',id,e.message);throw e;}finally{await save();}}
async function save(){await writeFile(path.join(out,'results.json'),JSON.stringify({date:new Date().toISOString(),startedAtUTC,node:process.version,sourceVersions:checkedSources,browser:version,mode:'Chrome for Testing, disposable profile. Playwright routes port 4318 to isolated loopback server. OpenAI stub only.',results},null,2));}
const msg=(type,extra={})=>control.evaluate(async({type,extra})=>{const r=await chrome.runtime.sendMessage({type,...extra});if(!r.ok)throw Error(r.error);return r.data;},{type,extra});
const settle=()=>new Promise(r=>setTimeout(r,200));
try{
 context=await launch();version=context.browser()?.version()||'Chrome for Testing';
 const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:15000});
 base=new URL(worker.url()).origin; // chrome-extension scheme has opaque URL origin; construct explicitly.
 base=`chrome-extension://${new URL(worker.url()).hostname}`;
 const extensionId=new URL(worker.url()).hostname;
 const config=loadConfig({CLEARBUG_EXTENSION_ID:extensionId},temp);config.demoPath=path.join(root,'demo');
 server=createApp(config,{fetchImpl:async(_url,options)=>{
  if(!allowMock)throw Error('Unexpected upstream request in keyless test');mockCalls++;
  if(delayMock)await new Promise(resolve=>{releaseMock=resolve;});
  const input=JSON.parse(JSON.parse(options.body).input);
  const result=input.mode==='questions'?{questions:[{id:'q1',text:'Какой результат ожидался?'}],claims:[]}:{questions:[],claims:['title','summary','steps','actual','expected','environment','errors'].map(section=>section==='summary'?{section,text:input.sources.find(s=>s.id==='description').text,kind:'user',sourceIds:['description']}:{section,text:'Неизвестно в тестовой фикстуре.',kind:'unknown',sourceIds:[]})};
  if(input.mode==='report' && input.sources.some(s=>s.id.startsWith('error-') && s.text.includes('DEMO-02'))){
   result.claims=result.claims.filter(c=>c.section!=='errors');
  }
  return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]}],usage:{input_tokens:10,output_tokens:10,total_tokens:20}}),{status:200,headers:{'Content-Type':'application/json','x-request-id':'mock-browser-test'}});
 }});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const page=await context.newPage();await page.goto('http://127.0.0.1:4318/demo/?marker=CB_URL_SECRET#CB_FRAGMENT');
 control=await context.newPage();await control.goto(base+'/popup.html');
 const tab=await control.evaluate(async()=>{const tabs=await chrome.tabs.query({});return tabs.find(t=>t.url?.startsWith('http://127.0.0.1:4318/demo/'));});assert.ok(tab);
 await check('B-01','Учебный сайт воспроизводит оба намеренных дефекта',async()=>{
  await page.locator('#plus').click();assert.match(await page.locator('#total').innerText(),/2\s?500/);
  const error=page.waitForEvent('pageerror');await page.locator('#checkout').click();assert.match((await error).message,/DEMO-02/);
  await page.screenshot({path:path.join(out,'demo.png'),fullPage:true});
 });
 let id;
 await check('B-02','Сбор выключен до старта; значения полей не собираются',async()=>{
  assert.equal(Object.keys((await msg('STATE')).reports).length,0);
  await page.reload();
  await page.bringToFront();
  const cdp=await context.newCDPSession(page);const {targetInfo}=await cdp.send('Target.getTargetInfo');
  const browserCdp=await context.browser().newBrowserCDPSession();
  const targets=await browserCdp.send('Target.getTargets',{filter:[{type:'tab'}]});
  const tabTarget=targets.targetInfos.find(t=>t.url===page.url());assert.ok(tabTarget,JSON.stringify(targets));
  await browserCdp.send('Extensions.triggerAction',{id:extensionId,targetId:tabTarget.targetId});
  await settle();const popup=context.pages().find(p=>p!==control&&p.url()===base+'/popup.html');
  if(popup){await popup.locator('#start').click();await settle();id=(await msg('STATE')).lastReportId;await popup.close();}
  else{const r=await msg('START',{tabId:tab.id});id=r.id;}
  await page.locator('#test-text').fill('CB_TEXT_SECRET_9381');await page.locator('#test-password').fill('CB_PASSWORD_SECRET_9381');
  await page.locator('#test-notes').fill('CB_NOTES_SECRET_9381');await page.locator('[contenteditable]').fill('CB_EDITABLE_SECRET_9381');
  await page.locator('#plus').click();await page.locator('#checkout').click();await page.locator('#reject').click();await settle();
  const s=await msg('STATE');const data=JSON.stringify(s.reports[id]);assert.ok(s.reports[id].events.some(e=>e.type==='click'));assert.ok(s.reports[id].events.some(e=>e.category==='error'));assert.ok(s.reports[id].events.some(e=>e.category==='unhandledrejection'));
  for(const marker of ['CB_TEXT_SECRET','CB_PASSWORD_SECRET','CB_NOTES_SECRET','CB_EDITABLE_SECRET','CB_ERROR_MARKER','CB_URL_SECRET','CB_FRAGMENT'])assert.ok(!data.includes(marker),marker+' leaked');
 });
 await check('B-03','Другая вкладка исключена; остановка прекращает события',async()=>{
  const other=await context.newPage();await other.goto('http://127.0.0.1:4318/demo/');const before=(await msg('STATE')).reports[id].events.length;
  await other.locator('#plus').click();await settle();assert.equal((await msg('STATE')).reports[id].events.length,before);
  await msg('STOP');await page.locator('#test-text').click();await settle();assert.equal((await msg('STATE')).reports[id].events.length,before);await other.close();
 });
 await check('B-04','Снимок скрывает поля, исходные стили восстановлены',async()=>{
  await page.bringToFront();await msg('CAPTURE',{reportId:id,tabId:tab.id});
  const r=(await msg('STATE')).reports[id];assert.ok(r.screenshot.dataUrl.startsWith('data:image/png;base64,'));
  await writeFile(path.join(out,'masked-screenshot.png'),Buffer.from(r.screenshot.dataUrl.split(',')[1],'base64'));
  assert.equal(await page.locator('#test-text').evaluate(e=>getComputedStyle(e).visibility),'visible');
  return 'PNG сохранён для отдельного визуального просмотра; проверка изображения не заменена проверкой base64.';
 });
 await check('B-05','Перезагрузка останавливает сессию',async()=>{
  await msg('START',{tabId:tab.id});await page.reload();await settle();assert.equal((await msg('STATE')).active,null);
 });
 await msg('UPDATE',{reportId:id,patch:{title:'Неверная сумма в Trace Shop',description:'После увеличения количества до двух сумма неверна.',actual:'Показано 2 500 ₽ при двух товарах.',expected:'2 × 1 200 ₽ = 2 400 ₽.',manual:{opened:false,repeated:false,compared:false,status:'not_checked',comment:'Автоматизированный учебный прогон. Ручная проверка человеком не выполнена.'}}});
 await check('B-06','Редактор открывает сохранённый отчёт и экспортирует Markdown',async()=>{
  await control.goto(base+`/editor.html?id=${id}`);await control.locator('#title').waitFor();await control.screenshot({path:path.join(out,'editor.png'),fullPage:true});
  const downloads=[];const listener=d=>downloads.push(d);control.on('download',listener);
  await control.locator('#export').click();
  await control.waitForFunction(()=>document.querySelector('#message').textContent.length>0);
  await control.waitForTimeout(1000);
  const items=await control.evaluate(()=>chrome.downloads.search({}));const mdItem=items.find(x=>x.mime==='text/markdown'&&x.state==='complete');assert.ok(mdItem,'Markdown download completed');
  assert.ok(downloads.some(d=>d.suggestedFilename().endsWith('.md')),'Suggested Markdown filename retained');
  // Read generated Markdown through the production module as well, to check its contents.
  const md=await control.evaluate(async()=>{const {markdown}=await import('./model.mjs');const s=await chrome.storage.local.get('reports');const id=new URL(location.href).searchParams.get('id');return markdown(s.reports[id]);});
  assert.ok(md.includes('Неверная сумма'));assert.ok(md.includes('Сообщено пользователем'));assert.ok(!md.includes('CB_PASSWORD_SECRET'));
  assert.equal(await readFile(mdItem.filename,'utf8'),md);await writeFile(path.join(out,'sample-report.md'),md);
  const pngItem=items.find(x=>x.mime==='image/png'&&x.state==='complete');assert.ok(pngItem);await writeFile(path.join(out,id+'.png'),await readFile(pngItem.filename));
  control.off('download',listener);
 });
 await check('B-07','Полный перезапуск браузера сохраняет отчёт и снимок; сбор выключен',async()=>{
  await context.close();context=await launch();control=await context.newPage();await control.goto(base+'/popup.html');
  const s=await msg('STATE');assert.equal(s.active,null);assert.equal(s.reports[id].title,'Неверная сумма в Trace Shop');assert.ok(s.reports[id].screenshot);assert.equal(s.reports[id].manual.status,'not_checked');
  return 'Browser context closed completely and relaunched with same isolated user-data directory.';
 });
 await check('B-08','Предпросмотр не вызывает OpenAI; отправка без ключа возвращает понятный отказ',async()=>{
  const answer=await control.evaluate(async()=>{
   const sources=[{id:'description',kind:'user',text:'Учебный дефект суммы. Ожидаемый результат пока неизвестен.'}];
   const p=await fetch('http://127.0.0.1:4318/api/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'questions',sources})}).then(r=>r.json());
   const sent=await fetch('http://127.0.0.1:4318/api/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({previewId:p.previewId,confirmed:true})}).then(r=>r.json());
   return {p,sent};
  });assert.ok(answer.p.previewId);assert.deepEqual(Object.keys(answer.p).sort(),['expiresAt','payload','previewId']);assert.equal(answer.p.payload.store,false);assert.equal(answer.sent.error.code,'KEY_NOT_CONFIGURED');
 });
 await check('B-09','UI: пустое описание, preview, согласие, отмена и изменение исходных данных',async()=>{
  await control.goto(base+`/editor.html?id=${id}`);await control.locator('#description').fill('   ');await control.locator('#questions').click();await control.waitForFunction(()=>document.querySelector('#message').textContent.includes('Добавьте описание'));assert.equal(mockCalls,0);
  await control.locator('#description').fill('Учебный дефект суммы');await control.locator('#questions').click();await control.locator('#preview').waitFor({state:'visible'});assert.equal(await control.locator('#send').isDisabled(),true);assert.equal(mockCalls,0);
  assert.doesNotMatch(await control.locator('#server-state').innerText(),/бюджет|осталось|\$/i);assert.doesNotMatch(await control.locator('#preview-info').innerText(),/оценка|стоимость|\$/i);
  const text=await control.locator('#payload').innerText();assert.ok(!text.includes('data:image'));assert.ok(!text.includes('CB_TEXT_SECRET'));
  await control.locator('#consent').check();await control.locator('#cancel').click();assert.equal(await control.locator('#preview').isVisible(),false);assert.equal(mockCalls,0);
  await control.locator('#questions').click();await control.locator('#preview').waitFor({state:'visible'});await control.locator('#actual').fill('Исправленное описание факта');assert.equal(await control.locator('#preview').isVisible(),false);assert.equal(mockCalls,0);
 });
 config.key='test-only-placeholder';allowMock=true;
 await check('B-10','UI с явной заглушкой: вопросы, ответ «не знаю», отчёт и защита правки во время запроса',async()=>{
  await control.locator('#expected').fill('');await control.locator('#questions').click();await control.locator('#preview').waitFor({state:'visible'});await control.locator('#consent').check();await control.locator('#send').click();await control.locator('#answers textarea').waitFor();await control.locator('#answers textarea').fill('Не знаю');
  await control.locator('#generate').click();await control.locator('#preview').waitFor({state:'visible'});assert.ok((await control.locator('#payload').innerText()).includes('Не знаю'));await control.locator('#consent').check();await control.locator('#send').click();await control.locator('#claims textarea').first().waitFor();
  await control.locator('#claims textarea').first().fill('Моя ручная правка');await control.locator('#title').click();await control.locator('#save').click();
  delayMock=true;await control.locator('#generate').click();await control.locator('#preview').waitFor({state:'visible'});await control.locator('#consent').check();await control.locator('#send').click();
  while(!releaseMock)await settle();await control.locator('#claims textarea').first().fill('Правка во время ожидания');await control.locator('#title').click();releaseMock();
  await control.waitForFunction(()=>document.querySelector('#message').textContent.includes('Ответ не применён'));
  assert.equal(await control.locator('#claims textarea').first().inputValue(),'Правка во время ожидания');
  return 'Внешняя функция fetch заменена тестовой фикстурой; это не результат реального ИИ. Проверено 3 явных подтверждения.';
 });
 await check('B-11','Сохранение не обновляет дату ручной отметки',async()=>{
  await control.locator('#reproduction').selectOption('not_reproduced');await control.locator('#save').click();await settle();const first=(await msg('STATE')).reports[id].manual.checkedAt;
  await control.locator('#title').fill('Новая редакция заголовка');await control.locator('#save').click();await settle();assert.equal((await msg('STATE')).reports[id].manual.checkedAt,first);
  return 'Статус задан автоматикой только для проверки метаданных, не утверждение о ручной проверке человеком.';
 });
 await check('B-12','Неподдерживаемая страница не включает сбор',async()=>{
  const unsupported=await context.newPage();await unsupported.goto('chrome://version');const t=await control.evaluate(async()=>{return(await chrome.tabs.query({})).find(t=>t.active);});
  await assert.rejects(msg('START',{tabId:t.id}));assert.equal((await msg('STATE')).active,null);await unsupported.close();
 });
 await check('B-13','Заголовок: правка черновика, верхнее поле, список, повторный ИИ и реальный экспорт согласованы',async()=>{
  delayMock=false;releaseMock=null;
  await control.goto(base+`/editor.html?id=${id}`);await control.locator('#claims textarea').first().waitFor();
  const claimTitle=control.getByRole('textbox',{name:'Заголовок — правка',exact:true});
  const assertUI=async title=>{assert.equal(await control.locator('#title').inputValue(),title);assert.equal(await claimTitle.inputValue(),title);assert.equal(await control.locator('#reports .selected').innerText(),title);assert.ok((await control.locator('#markdown').textContent()).startsWith('# '+title+'\n'));};
  await claimTitle.fill('Два товара посчитаны неверно');await assertUI('Два товара посчитаны неверно');
  await control.locator('#save').click();await settle();
  let saved=(await msg('STATE')).reports[id];assert.equal(saved.titleEvidence.manual,true);assert.equal(saved.edits.find(e=>e.id===saved.titleEvidence.sourceIds[0]).text,saved.title);
  await control.locator('#generate').click();await control.locator('#preview').waitFor({state:'visible'});await control.locator('#consent').check();await control.locator('#send').click();await control.waitForFunction(()=>document.querySelector('#message').textContent.includes('Получен ИИ-черновик'));
  await assertUI('Два товара посчитаны неверно');
  await control.locator('#title').fill('Неверная сумма двух товаров');await assertUI('Неверная сумма двух товаров');
  await control.locator('#description').fill('После увеличения количества до двух сумма неверна; уточнено вручную.');
  assert.equal(await control.locator('#title').inputValue(),'Неверная сумма двух товаров');
  await control.locator('#manual-draft').click();await settle();await assertUI('Неверная сумма двух товаров');
  await control.locator('#save').click();await settle();await control.reload();await claimTitle.waitFor();await assertUI('Неверная сумма двух товаров');
  const download=control.waitForEvent('download',{predicate:d=>d.suggestedFilename().endsWith('.md')});await control.locator('#export').click();const downloaded=await download;const file=await downloaded.path();assert.ok(file);const md=await readFile(file,'utf8');
  saved=(await msg('STATE')).reports[id];assert.ok(md.startsWith('# Неверная сумма двух товаров\n'));assert.ok(md.includes('Происхождение заголовка: Сообщено пользователем'));assert.ok(md.includes(saved.titleEvidence.sourceIds[0]));
  await writeFile(path.join(out,'title-regression-report.md'),md);
  await context.close();context=await launch();control=await context.newPage();await control.goto(base+`/editor.html?id=${id}`);await control.locator('#title').waitFor();
  assert.equal(await control.locator('#title').inputValue(),'Неверная сумма двух товаров');assert.equal(await control.locator('#reports .selected').innerText(),'Неверная сумма двух товаров');
  await control.screenshot({path:path.join(out,'title-regression-editor.png'),fullPage:true});
  return 'Реальные правки UI, export/download, перезагрузка редактора и полный перезапуск браузера. Повторный ИИ — явная фикстура.';
 });
 await check('B-14','Заголовок: новый ответ ИИ заменяет только незаданный заголовок',async()=>{
  const s=await msg('STATE');const fresh=Object.values(s.reports).find(r=>r.id!==id);assert.ok(fresh);
  await msg('UPDATE',{reportId:fresh.id,patch:{description:'Учебный пример для проверки заголовка'}});
  await control.goto(base+`/editor.html?id=${fresh.id}`);await control.locator('#description').waitFor();
  await control.locator('#generate').click();await control.locator('#preview').waitFor({state:'visible'});await control.locator('#consent').check();await control.locator('#send').click();await control.waitForFunction(()=>document.querySelector('#message').textContent.includes('Получен ИИ-черновик'));
  const title='Неизвестно в тестовой фикстуре.';assert.equal(await control.locator('#title').inputValue(),title);assert.equal(await control.getByRole('textbox',{name:'Заголовок — правка',exact:true}).inputValue(),title);assert.equal(await control.locator('#reports .selected').innerText(),title);assert.ok((await control.locator('#markdown').textContent()).startsWith('# '+title+'\n'));
  assert.equal((await msg('STATE')).reports[fresh.id].titleEvidence.manual,false);
 });
 let shop, shopTab, featureId;
 async function openShop(suffix='?q=CB_QUERY_PRIVATE#CB_HASH_PRIVATE'){
  shop=await context.newPage();
  await shop.goto('http://127.0.0.1:4318/demo/'+suffix);
  await shop.bringToFront();
  const cdp=await context.browser().newBrowserCDPSession();
  const target=(await cdp.send('Target.getTargets',{filter:[{type:'tab'}]})).targetInfos.find(t=>t.url===shop.url());
  await cdp.send('Extensions.triggerAction',{id:extensionId,targetId:target.targetId});
  await settle();
  const popup=context.pages().find(p=>p!==control&&p.url()===base+'/popup.html');
  if(popup)await popup.close();
  shopTab=await control.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url)?.id,shop.url());
  assert.ok(shopTab);
 }
 await check('B-15','Базовый режим не содержит подписей, пути и текста ошибок. Дополнительные параметры выбираются в окне расширения',async()=>{
  const state=await msg('STATE'),old=state.reports[id];
  assert.ok(old.events.every(e=>!e.name&&!e.message));
  assert.equal(old.session.pathname,undefined);
  assert.deepEqual(state.options,{clicks:true,errors:true,environment:true,names:false,pathname:false,messages:false});
  await control.goto(base+'/popup.html');
  await control.locator('.settings summary').click();
  for(const name of ['names','pathname','messages']){
   const box=control.locator('input[name="'+name+'"]');
   await box.check();
   await control.waitForFunction(()=>!document.getElementById('options').disabled);
   assert.equal((await msg('STATE')).options[name],true);
  }
  await control.locator('main').scrollIntoViewIfNeeded();
  await control.screenshot({path:path.join(out,'settings.png'),clip:{x:0,y:0,width:390,height:Math.ceil(await control.locator('main').evaluate(el=>el.offsetTop+el.offsetHeight))}});
  await context.close(); context=await launch();
  control=await context.newPage();await control.goto(base+'/popup.html');
  assert.ok(Object.values((await msg('STATE')).options).every(Boolean));
 });
 await check('B-16','После перезапуска включённые параметры действуют. Сбор защищён от смены настроек на ходу',async()=>{
  await openShop();
  const r=await msg('START',{tabId:shopTab});featureId=r.id;
  assert.equal(r.session.pathname,'/demo/');assert.ok(r.session.environment.language);
  await assert.rejects(msg('SET_OPTIONS',{options:{}}),/остановите сбор/);
  await shop.locator('#plus').click();await shop.locator('#checkout').click();await settle();
  const data=(await msg('STATE')).reports[featureId];
  assert.equal(data.events[0].name,'Увеличить количество');
  assert.equal(data.events[1].name,'Оформить заказ');
  assert.match(data.events[2].message,/DEMO-02: checkout confirmation unavailable/);
  assert.doesNotMatch(JSON.stringify(data),/CB_QUERY_PRIVATE|CB_HASH_PRIVATE/);
  await msg('STOP');
 });
 await check('B-17','Редактор, предпросмотр и экспорт показывают один путь, подпись, ручное уточнение и текст ошибки',async()=>{
  await control.goto(base+'/editor.html?id='+featureId);
  await control.locator('#description').fill('После нажатия «Оформить заказ» подтверждение не появилось.');
  await control.locator('#events input').first().fill('Увеличил количество товара до двух');
  await control.locator('#title').fill('Не удаётся оформить заказ');
  await control.locator('#save').click();await settle();
  await control.reload();
  await control.locator('#events input').first().waitFor();
  assert.match(await control.locator('#page-address').innerText(),/4318\/demo\//);
  assert.match(await control.locator('#events strong').first().innerText(),/Увеличить количество/);
  assert.match(await control.locator('.error-text').innerText(),/checkout confirmation unavailable/);
  const eventBox=control.locator('#events').locator('..');
  await eventBox.screenshot({path:path.join(out,'collected.png')});
  const calls=mockCalls;
  await control.locator('#questions').click();await control.locator('#preview').waitFor();
  const packet=JSON.parse(await control.locator('#payload').textContent());
  const sources=JSON.parse(packet.input).sources;
  assert.equal(sources.find(x=>x.text.includes('Увеличил количество')).kind,'user');
  assert.equal(sources.find(x=>x.text.includes('Увеличить количество')).kind,'collected');
  assert.equal(mockCalls,calls);await control.locator('#cancel').click();
  await control.locator('#manual-draft').click();await settle();
  const pending=control.waitForEvent('download');await control.locator('#export').click();
  const download=await pending;
  await download.saveAs(path.join(out,'options-report.md'));
  const md=await readFile(path.join(out,'options-report.md'),'utf8');
  for(const data of [packet.input,md]){
   for(const expected of ['Увеличить количество','Увеличил количество','Оформить заказ','checkout confirmation unavailable','127.0.0.1:4318/demo/'])assert.ok(data.includes(expected),expected);
   assert.doesNotMatch(data,/CB_QUERY_PRIVATE|CB_HASH_PRIVATE|data:image/);
  }
  assert.equal(md,await control.locator('#markdown').textContent());
 });
 await check('B-18','Вложенная ссылка, aria-labelledby, неизвестная кнопка и Promise без чтения объектов',async()=>{
  await shop.bringToFront();
  await shop.evaluate(()=>{
    document.querySelector('main').innerHTML='<a href="/private?token=SECRET" id="a"><span>View cart</span></a><span id="caption">Оплатить</span><button aria-labelledby="caption" id="labelled">₽</button><button id="empty"></button>';
    document.querySelector('#a').onclick=e=>e.preventDefault();
  });
  const r=await msg('START',{tabId:shopTab});
  for(const s of ['#a span','#labelled','#empty'])await shop.locator(s).click();
  await shop.evaluate(()=>{Promise.reject(new Error('Checkout failed'));Promise.reject({message:'IGNORED_OBJECT'});});
  await settle();await msg('STOP');
  const data=(await msg('STATE')).reports[r.id];
  assert.equal(data.events[0].control,'link');assert.equal(data.events[0].name,'View cart');
  assert.equal(data.events[1].name,'Оплатить');assert.equal(data.events[2].name,undefined);
  assert.ok(data.events.some(e=>e.category==='unhandledrejection'&&e.message==='Checkout failed'));
  assert.doesNotMatch(JSON.stringify(data),/IGNORED_OBJECT|SECRET/);
 });
 await check('B-19','Даже при включённых дополнениях поля, редактируемый текст, чувствительные подписи и ошибки отбрасываются',async()=>{
  await shop.evaluate(()=>{
   document.querySelector('main').innerHTML='<input id="p" type="password" value="DO_NOT_READ"><button aria-labelledby="p" id="anon"></button><button id="contact">alice@example.test</button><div role="button" id="edit" contenteditable="true">PRIVATE_EDIT</div><button id="wrapper">PRIVATE_FORM<input value="PRIVATE_VALUE"></button>';
  });
  const r=await msg('START',{tabId:shopTab});
  for(const s of ['#p','#anon','#contact','#edit','#wrapper'])await shop.locator(s).click();
  await shop.evaluate(()=>{Promise.reject(new Error('password: DO_NOT_READ'));setTimeout(()=>{throw Error('token=CB_PRIVATE')},0);});
  await settle();await msg('STOP');
  const saved=(await msg('STATE')).reports[r.id];
  assert.ok(saved.events.length>=7);
  assert.ok(saved.events.every(e=>!e.message&&!e.name));
  assert.doesNotMatch(JSON.stringify(saved),/PRIVATE|DO_NOT_READ|alice/);
 });
 await check('B-20','Отключение кликов, ошибок и окружения. Ранее собранные факты не меняются',async()=>{
  await msg('SET_OPTIONS',{options:{clicks:false,errors:false,environment:false,names:true,messages:true}});
  const r=await msg('START',{tabId:shopTab});await shop.locator('#contact').click();
  await shop.evaluate(()=>{Promise.reject('Unhandled test');});await settle();await msg('STOP');
  const s=await msg('STATE');assert.equal(s.reports[r.id].events.length,0);
  assert.equal(s.reports[r.id].session.environment,null);assert.equal(s.reports[r.id].session.pathname,undefined);
  assert.equal(s.options.names,false);assert.equal(s.options.messages,false);
  assert.equal(s.reports[featureId].events[0].name,'Увеличить количество');
  await msg('SET_OPTIONS',{options:{}});
 });
 await check('B-21','Другая разметка и адрес вне стенда. Английские подписи и отказ от чувствительного пути',async()=>{
  await msg('SET_OPTIONS',{options:{names:true,pathname:true,messages:true}});
  const other=await context.newPage();
  const url='https://alternate.example.test/reset/shortvalue?marker=private#hidden';
  await other.route('https://alternate.example.test/**',route=>route.fulfill({
    contentType:'text/html',body:'<button title="Save changes"><span aria-hidden="true">+</span></button><a href="/none" role="button">Add to cart</a>'
  }));
  await other.goto(url);await other.bringToFront();
  const cdp=await context.browser().newBrowserCDPSession();
  const target=(await cdp.send('Target.getTargets',{filter:[{type:'tab'}]})).targetInfos.find(t=>t.url===url);
  await cdp.send('Extensions.triggerAction',{id:extensionId,targetId:target.targetId});await settle();
  const popup=context.pages().find(p=>p!==control&&p.url()===base+'/popup.html');
  if(popup)await popup.close();
  const tabId=await control.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,url);
  const r=await msg('START',{tabId});
  await other.evaluate(()=>document.querySelector('a').onclick=e=>e.preventDefault());
  await other.locator('button span').click();await other.locator('a').click();await settle();
  await msg('STOP');
  const data=(await msg('STATE')).reports[r.id];
  assert.equal(data.session.origin,'https://alternate.example.test');assert.equal(data.session.pathname,'');
  assert.deepEqual(data.events.map(e=>e.name),['Save changes','Add to cart']);
  assert.doesNotMatch(JSON.stringify(data),/shortvalue|marker=private|#hidden/);
  return 'Синтетическая страница загружена через Playwright в отдельном origin. Реальный сторонний сайт не использовался.';
 });
 function assertSections(md){
  const section=name=>md.split('## '+name+'\n')[1].split('\n## ')[0];
  assert.match(section('Ошибки JavaScript'),/DEMO-02: checkout confirmation unavailable[\s\S]*Собрано.*error-/);
  assert.match(section('Окружение'),/Chrome\/[\s\S]*область просмотра[\s\S]*environment/i);
  assert.match(section('Шаги'),/Увеличить количество[\s\S]*Сообщено пользователем.*label-event-[\s\S]*Оформить заказ/);
 }
 await check('B-22','Экспорт ручного и старого черновика заполняет разделы шагов, окружения и ошибок',async()=>{
  assertSections(await readFile(path.join(out,'options-report.md'),'utf8'));
  const r=(await msg('STATE')).reports[featureId];
  const claims=r.claims.filter(c=>!['steps','environment','errors'].includes(c.section));
  await msg('UPDATE',{reportId:featureId,patch:{claims}});
  await control.goto(base+'/editor.html?id='+featureId);
  const error=control.getByRole('textbox',{name:'Ошибки JavaScript — правка',exact:true});
  await error.waitFor();
  assert.match(await error.inputValue(),/DEMO-02/);
  const pending=control.waitForEvent('download');await control.locator('#export').click();
  await (await pending).saveAs(path.join(out,'restored-draft.md'));
  const md=await readFile(path.join(out,'restored-draft.md'),'utf8');
  assertSections(md);assert.equal(md,await control.locator('#markdown').textContent());
 });
 await check('B-23','Тестовый ответ ИИ пропустил ошибки и отметил шаги и окружение неизвестными',async()=>{
  await control.locator('#generate').click();await control.locator('#preview').waitFor();
  await control.locator('#consent').check();await control.locator('#send').click();
  await control.waitForFunction(()=>document.querySelector('#message').textContent.includes('Получен ИИ-черновик'));
  assertSections(await control.locator('#markdown').textContent());
  const pending=control.waitForEvent('download');await control.locator('#export').click();
  await (await pending).saveAs(path.join(out,'mock-draft.md'));
  assertSections(await readFile(path.join(out,'mock-draft.md'),'utf8'));
  const error=control.getByRole('textbox',{name:'Ошибки JavaScript — правка',exact:true});
  await error.fill('Проверил текст сообщения вручную');
  await control.locator('#save').click();
  await control.waitForFunction(()=>document.querySelector('#message').textContent.includes('Отчёт сохранён'));
  await control.reload();await error.waitFor();
  assert.equal(await error.inputValue(),'Проверил текст сообщения вручную');
  const edited=await control.locator('#markdown').textContent();
  assert.match(edited,/## Ошибки JavaScript\nПроверил текст сообщения вручную[\s\S]*?Сообщено пользователем.*edit-/);
  await control.locator('#generate').click();await control.locator('#preview').waitFor();
  await control.locator('#consent').check();await control.locator('#send').click();
  await control.waitForFunction(()=>document.querySelector('#message').textContent.includes('Получен ИИ-черновик'));
  assert.equal(await error.inputValue(),'Проверил текст сообщения вручную');
 });
 assert.deepEqual(await sourceVersions(),checkedSources,'Source files changed during browser checks');
 await mkdir(path.join(root,'evidence/history'),{recursive:true});
 try{await copyFile(path.join(root,'evidence/qa-source-versions.json'),path.join(root,'evidence/history/qa-source-versions-before-draft-fix.json'),1);}catch(e){if(!['ENOENT','EEXIST'].includes(e.code))throw e;}
 await writeFile(path.join(root,'evidence/qa-source-versions.json'),JSON.stringify({checkedAtUTC:new Date().toISOString(),checkedBy:'ClearBug 0.2.0 automated browser checks',browserResults:'draft-fix/browser/results.json',files:checkedSources},null,2)+'\n');
 console.log('Browser checks complete.');
}catch(error){console.error(error.stack);process.exitCode=1;}
finally{await save();await context?.close();if(server)await new Promise(r=>server.close(r));}
