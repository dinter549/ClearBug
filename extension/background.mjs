import {newReport,safeOrigin,cleanText,LIMITS,verifyClaims,sourcesFor,normalizeTitle,syncTitle,reviseTitle} from './model.mjs';
import {collectionOptions,filteredPath,extraEvidence} from './collection.mjs';
async function settings(){
 const v=await chrome.storage.local.get(['collectionOptions']);
 return collectionOptions(v.collectionOptions);
}
let queue=Promise.resolve();
function serial(fn){const run=queue.then(fn);queue=run.catch(()=>{});return run;}
const state=async()=>{const v=await chrome.storage.local.get(['reports','lastReportId']);let migrated=false;for(const r of Object.values(v.reports||{})){if(!r.titleEvidence)migrated=true;normalizeTitle(r);}if(migrated)await chrome.storage.local.set({reports:v.reports});return {reports:v.reports||{},lastReportId:v.lastReportId||null};};
async function write(s){await chrome.storage.local.set(s);}
async function active(){return (await chrome.storage.session.get('active')).active||null;}
async function cleanup(tabId){for(const world of ['ISOLATED','MAIN'])try{await chrome.scripting.executeScript({target:{tabId},world,func:()=>{globalThis.__clearbugCollector?.stop();globalThis.__clearbugErrors?.stop();}});}catch{}}
async function stop(reason='Остановлено пользователем'){
 const a=await active();if(!a)return null;
 await chrome.storage.session.remove('active');
 await cleanup(a.tabId);
 const s=await state(),r=s.reports[a.reportId];if(r){r.session.stoppedAt=new Date().toISOString();r.session.stopReason=reason;r.updatedAt=r.session.stoppedAt;await write(s);}
 await chrome.action.setBadgeText({text:''});return r;
}
const ready=(async()=>{
 await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
 const a=await active();if(!a){const s=await state();let changed=false;for(const r of Object.values(s.reports))if(!r.session.stoppedAt){r.session.stoppedAt=new Date().toISOString();r.session.stopReason='Сбор завершён: браузер был закрыт или сессия прервана';changed=true;}if(changed)await write(s);}
})();
async function start(tabId){
 const tab=await chrome.tabs.get(tabId),origin=safeOrigin(tab.url);if(!origin)throw new Error('Сбор поддерживается только на обычных HTTP(S)-страницах. Откройте учебный сайт.');
 await stop('Начата новая сессия');
 const s=await state();if(Object.keys(s.reports).length>=LIMITS.reports)throw new Error('Достигнут лимит 30 отчётов. Экспортируйте и удалите ненужные.');
 const options=await settings();
 const [{result:environment}]=options.environment ? await chrome.scripting.executeScript({target:{tabId},func:()=>({userAgent:navigator.userAgent,platform:navigator.platform,language:navigator.language,viewport:{width:innerWidth,height:innerHeight},time:new Date().toISOString()})}) : [{result:null}];
 const id=crypto.randomUUID(),sessionId=crypto.randomUUID(),eventName=`clearbug-${crypto.randomUUID()}`;
 const report=newReport(id,tabId,origin,environment);
 report.session.options=options;
 if(options.pathname) report.session.pathname=filteredPath(tab.url);
 s.reports[id]=report;s.lastReportId=id;await write(s);await chrome.storage.session.set({active:{reportId:id,tabId,sessionId}});
 try{
  await chrome.scripting.executeScript({target:{tabId},world:'ISOLATED',func:(config)=>{globalThis.__clearbugConfig=config;},args:[{sessionId,eventName,options}]});
  await chrome.scripting.executeScript({target:{tabId},files:['collector.js']});
  if(options.errors) await chrome.scripting.executeScript({target:{tabId},world:'MAIN',func:(channel)=>{globalThis.__clearbugErrorChannel=channel;},args:[{eventName,messages:options.messages}]});
  if(options.errors) await chrome.scripting.executeScript({target:{tabId},world:'MAIN',files:['page-errors.js']});
  await chrome.action.setBadgeText({text:'REC'});await chrome.action.setBadgeBackgroundColor({color:'#d14444'});
 }catch{await stop('Не удалось подключить сборщик');throw new Error('Браузер запретил сбор на этой странице.');}
 return report;
}
async function addEvent(msg,sender){
 const a=await active();if(!a||msg.sessionId!==a.sessionId||sender.tab?.id!==a.tabId||sender.frameId!==0)return;
 const e=msg.event;if(!e||!['click','error'].includes(e.type))return;
 const now=new Date().toISOString();let event;
 if(e.type==='click'){
  if(!/^[a-z0-9]{1,30}$/.test(e.tag)||typeof e.path!=='string'||e.path.length>700||!/^([a-z0-9]+:nth-of-type\([1-9][0-9]*\))( > [a-z0-9]+:nth-of-type\([1-9][0-9]*\))*$/.test(e.path)||!Number.isInteger(e.x)||!Number.isInteger(e.y))return;
  event={id:`event-${crypto.randomUUID()}`,type:'click',tag:e.tag,path:e.path,x:Math.max(-1e5,Math.min(e.x,1e5)),y:Math.max(-1e5,Math.min(e.y,1e5)),at:now};
 }else{
  if(!['error','unhandledrejection'].includes(e.category))return;
  event={id:`error-${crypto.randomUUID()}`,type:'error',category:e.category,line:Number.isInteger(e.line)?Math.max(0,Math.min(e.line,1e7)):null,column:Number.isInteger(e.column)?Math.max(0,Math.min(e.column,1e7)):null,at:now};
 }
 const s=await state(),r=s.reports[a.reportId];if(!r)return;
 const options=collectionOptions(r.session.options);
 if(e.type==='click' ? !options.clicks : !options.errors) return;
 Object.assign(event,extraEvidence(e,options));
 if(r.events.length>=LIMITS.events){await stop('Достигнут лимит 40 событий; начните новую сессию для продолжения');return;}
 r.events.push(event);r.updatedAt=now;await write(s);
}
async function capture(reportId,tabId){
 const s=await state(),r=s.reports[reportId];if(!r)throw new Error('Сначала начните сбор, затем остановите его.');
 if(r.session.tabId!==tabId)throw new Error('Вернитесь во вкладку, где собирали сведения.');
 const a=await active();if(a)throw new Error('Сначала остановите сбор.');
 const tab=await chrome.tabs.get(tabId);if(!tab.active||safeOrigin(tab.url)!==r.session.origin)throw new Error('Откройте исходную вкладку и повторите снимок.');
 try{
  const [{result:prepared}]=await chrome.scripting.executeScript({target:{tabId},func:async()=>{
   globalThis.__clearbugMask?.restore();
   if(document.querySelectorAll('*').length>20000)return false;
   const selectors='input,textarea,select,[contenteditable]:not([contenteditable="false"]),iframe,frame,canvas,video,object,embed';
   const elements=new Set(document.querySelectorAll(selectors));for(const el of document.querySelectorAll('*'))if(el.shadowRoot||el.localName.includes('-'))elements.add(el);
   const old=[];for(const el of elements){old.push([el,el.style.getPropertyValue('opacity'),el.style.getPropertyPriority('opacity'),el.style.getPropertyValue('visibility'),el.style.getPropertyPriority('visibility')]);el.style.setProperty('opacity','0','important');el.style.setProperty('visibility','hidden','important');}
   let dirty=false;const observer=new MutationObserver(()=>{dirty=true;});observer.observe(document,{subtree:true,attributes:true,childList:true,characterData:true});
   let timer;
   const restore=()=>{clearTimeout(timer);observer.disconnect();for(const [el,o,op,v,vp]of old){if(o)el.style.setProperty('opacity',o,op);else el.style.removeProperty('opacity');if(v)el.style.setProperty('visibility',v,vp);else el.style.removeProperty('visibility');}delete globalThis.__clearbugMask;};
   globalThis.__clearbugMask={valid:()=>!dirty&&old.every(([el])=>getComputedStyle(el).opacity==='0'),restore};timer=setTimeout(restore,5000);
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));return globalThis.__clearbugMask?.valid()??false;
  }});
  if(!prepared)throw new Error('Страница меняется или слишком сложна. Снимок отменён: защиту полей нельзя подтвердить.');
  const [before]=await chrome.tabs.query({active:true,windowId:tab.windowId});if(before?.id!==tabId)throw new Error('Активная вкладка изменилась. Снимок отменён.');
  const dataUrl=await chrome.tabs.captureVisibleTab(tab.windowId,{format:'png'});
  const [after]=await chrome.tabs.query({active:true,windowId:tab.windowId});
  const [{result:valid}]=await chrome.scripting.executeScript({target:{tabId},func:()=>globalThis.__clearbugMask?.valid()??false});
  if(!valid||after?.id!==tabId)throw new Error('Содержимое страницы изменилось. Небезопасный снимок отброшен.');
  if(dataUrl.length>4_500_000)throw new Error('Снимок слишком большой для локального хранения. Уменьшите окно.');
  r.screenshot={dataUrl,capturedAt:new Date().toISOString()};r.updatedAt=new Date().toISOString();await write(s);return r;
 }finally{try{await chrome.scripting.executeScript({target:{tabId},func:()=>globalThis.__clearbugMask?.restore()});}catch{}}
}
async function update(msg){
 const s=await state(),r=s.reports[msg.reportId];if(!r)throw new Error('Отчёт не найден.');
 const p=msg.patch||{};
 for(const field of ['description','actual','expected'])if(typeof p[field]==='string')r[field]=cleanText(p[field]);
 if(p.labels&&typeof p.labels==='object'){r.labels={};for(const e of r.events)if(typeof p.labels[e.id]==='string')r.labels[e.id]=cleanText(p.labels[e.id],400);}
 if(Array.isArray(p.answers))r.answers=p.answers.slice(0,6).map(a=>({id:/^answer-[a-zA-Z0-9_-]+$/.test(a.id)?a.id:`answer-${crypto.randomUUID()}`,question:cleanText(a.question,300),text:cleanText(a.text,1500)}));
 if(p.manual){const next={opened:!!p.manual.opened,repeated:!!p.manual.repeated,compared:!!p.manual.compared,status:['not_checked','reproduced','not_reproduced'].includes(p.manual.status)?p.manual.status:'not_checked',comment:cleanText(p.manual.comment,1500)};const manualChanged=Object.keys(next).some(k=>next[k]!==r.manual[k]);next.checkedAt=next.status==='not_checked'?null:manualChanged?new Date().toISOString():r.manual.checkedAt;r.manual=next;}
 if(Array.isArray(p.edits)){
  const referenced=new Set([...(p.titleEvidence?.sourceIds||r.titleEvidence.sourceIds),...(p.claims||r.claims).flatMap(c=>c.sourceIds||[])]);
  const edits=p.edits.filter(e=>/^edit-[a-zA-Z0-9_-]+$/.test(e.id));
  const pinned=edits.filter(e=>referenced.has(e.id));
  if(pinned.length>100)throw new Error('Слишком много используемых источников правок.');
  const remaining=100-pinned.length;
  r.edits=[...pinned,...(remaining?edits.filter(e=>!referenced.has(e.id)).slice(-remaining):[])].map(e=>({id:e.id,kind:'user',text:cleanText(e.text),at:cleanText(e.at,40)}));
 }
 if(Array.isArray(p.claims)){
  const snapshot=Array.isArray(p.aiSources)?p.aiSources.filter(x=>/^[a-zA-Z0-9_-]{1,80}$/.test(x.id)&&['collected','user','unknown'].includes(x.kind)&&typeof x.text==='string').slice(0,100).map(x=>({id:x.id,kind:x.kind,text:cleanText(x.text)})):r.aiSources||[];
  r.claims=verifyClaims(p.claims,[...sourcesFor(r),...snapshot,...r.edits]);r.aiSources=snapshot;
 }
 if(p.titleEvidence){
  const c=verifyClaims([{section:'title',text:typeof p.title==='string'?p.title:r.title,kind:p.titleEvidence.kind,sourceIds:p.titleEvidence.sourceIds}],[...sourcesFor(r),...(r.aiSources||[]),...r.edits])[0];
  r.title=cleanText(c.text,200).replace(/[\r\n]/g,' ');r.titleEvidence={kind:c.kind,sourceIds:c.sourceIds,manual:c.kind==='user'&&!!p.titleEvidence.manual&&c.sourceIds.some(id=>id.startsWith('edit-'))};
 }else if(typeof p.title==='string')reviseTitle(r,p.title);
 syncTitle(r);
 if(p.aiMeta&&typeof p.aiMeta==='object')r.aiMeta={model:cleanText(p.aiMeta.model,100),requestId:cleanText(p.aiMeta.requestId,150),at:cleanText(p.aiMeta.at,40)};
 r.updatedAt=new Date().toISOString();await write(s);return r;
}
async function handle(msg,sender){
 await ready;
 if(msg.type==='EVENT'){await addEvent(msg,sender);return {ok:true};}
 if(sender.id!==chrome.runtime.id||!sender.url?.startsWith(chrome.runtime.getURL('')))throw new Error('Команда доступна только интерфейсу ClearBug.');
 switch(msg.type){
  case 'STATE':return {...await state(),active:await active(),options:await settings()};
  case 'SET_OPTIONS':{
   if(await active()) throw new Error('Для изменения настроек остановите сбор.');
   const options=collectionOptions(msg.options);
   await chrome.storage.local.set({collectionOptions:options});
   return options;
  }
  case 'START':return start(msg.tabId);
  case 'STOP':return stop();
  case 'CAPTURE':return capture(msg.reportId,msg.tabId);
  case 'UPDATE':return update(msg);
  case 'DELETE':{const a=await active();if(a?.reportId===msg.reportId)await stop('Отчёт удалён');const s=await state();delete s.reports[msg.reportId];if(s.lastReportId===msg.reportId)s.lastReportId=Object.keys(s.reports).at(-1)||null;await write(s);return {ok:true};}
  case 'OPEN':await chrome.tabs.create({url:chrome.runtime.getURL(`editor.html${msg.reportId?'?id='+encodeURIComponent(msg.reportId):''}`)});return {ok:true};
  default:throw new Error('Неизвестная команда.');
 }
}
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{serial(()=>handle(msg,sender)).then(data=>respond({ok:true,data}),e=>respond({ok:false,error:e.message||'Ошибка ClearBug'}));return true;});
chrome.tabs.onUpdated.addListener((tabId,change)=>{if(change.status==='loading')serial(async()=>{await ready;const a=await active();if(a?.tabId===tabId)await stop('Документ перезагружен или открыта другая страница');});});
chrome.tabs.onRemoved.addListener(tabId=>serial(async()=>{await ready;const a=await active();if(a?.tabId===tabId)await stop('Исходная вкладка закрыта');}));
