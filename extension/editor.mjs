import {addressInfo,coverage} from './collection.mjs';
import {sourcesFor,manualClaims,completeEvidence,reviseClaim,markdown,actionText,KIND_NAMES,SECTION_NAMES,normalizeTitle,syncTitle,reviseTitle,applyAIClaims,clearDraft,reportTitle} from './model.mjs';
const $=id=>document.getElementById(id),api='http://127.0.0.1:4318';
let reports={},report=null,preview=null,timer=null,saving=Promise.resolve(),busy=false,revision=0;
const message=(text,error=false)=>{$('message').textContent=text;$('message').className=error?'error':'';};
async function worker(type,extra={}){const response=await chrome.runtime.sendMessage({type,...extra});if(!response.ok)throw new Error(response.error);return response.data;}
function el(tag,text,className){const x=document.createElement(tag);if(text!==undefined)x.textContent=text;if(className)x.className=className;return x;}
function invalidate(){preview=null;$('preview').hidden=true;$('consent').checked=false;$('send').disabled=true;}
function patch(r){return Object.fromEntries(['title','titleEvidence','description','actual','expected','labels','answers','claims','edits','manual','aiSources','aiMeta'].filter(k=>r[k]!==undefined).map(k=>[k,structuredClone(r[k])]));}
function save(){clearTimeout(timer);if(!report)return saving;const id=report.id,p=patch(report),savedRevision=revision;$('save-state').textContent='Сохраняем…';saving=saving.catch(()=>{}).then(async()=>{const result=await worker('UPDATE',{reportId:id,patch:p});reports[id]=result;if(report?.id===id){report.updatedAt=result.updatedAt;if(savedRevision===revision)report.manual.checkedAt=result.manual.checkedAt;$('save-state').textContent='Сохранено локально';}return result;}).catch(e=>{if(report?.id===id)$('save-state').textContent='Не сохранено';message(e.message,true);throw e;});return saving;}
function changed(source=false){revision++;invalidate();if(source){clearDraft(report);$('title').value=report.title;renderClaims();}clearTimeout(timer);$('save-state').textContent='Есть изменения';timer=setTimeout(()=>save().catch(()=>{}),500);renderMarkdown();list();}
async function request(path,body){const response=await fetch(api+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(100000)});let result;try{result=await response.json();}catch{throw new Error('Локальный сервер вернул непонятный ответ.');}if(!response.ok)throw new Error(result.error?.message||`Ошибка сервера (${response.status})`);return result;}
async function health(){try{const h=await request('/api/health');$('server-state').textContent=`${h.model||'Модель не указана'} · ${h.keyConfigured?'ключ настроен':'ключ не настроен'}`;return h;}catch{$('server-state').textContent='Локальный сервер недоступен';throw new Error('Запустите локальный сервер по README: node server/index.mjs.');}}
async function run(fn){if(busy)return;busy=true;message('');try{await fn();}catch(e){message(e.message||'Не удалось выполнить действие',true);}finally{busy=false;}}
function list(){const box=$('reports');box.replaceChildren();for(const r of Object.values(reports).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))){const b=el('button',reportTitle(report?.id===r.id?report:r),report?.id===r.id?'selected':'');b.onclick=()=>run(async()=>{await save();select(r.id);});box.append(b);}}
function renderMarkdown(){if(!report)return;try{$('markdown').textContent=markdown(report);}catch(e){$('markdown').textContent=e.message;}}
function renderClaims(){const box=$('claims');box.replaceChildren();if(!report.claims.length){box.append(el('p','Черновика пока нет. Уточните сведения с ИИ или соберите его вручную.','muted'));return;}for(const [i,c]of report.claims.entries()){const row=el('div',undefined,'claim');row.append(el('h3',SECTION_NAMES[c.section]),el('span',KIND_NAMES[c.kind],'pill'),el('span',c.sourceIds.length?c.sourceIds.join(', '):'Источника нет','small muted'));const area=el('textarea');area.value=c.text;area.maxLength=c.section==='title'?200:4000;area.setAttribute('aria-label',`${SECTION_NAMES[c.section]} — правка`);let editId=null;area.oninput=()=>{if(c.section==='title'){editId=reviseTitle(report,area.value,editId);$('title').value=report.title;}else if(!editId){reviseClaim(report,i,area.value);editId=report.claims[i].sourceIds[0];}else{report.claims[i].text=area.value;const edit=report.edits.find(e=>e.id===editId);if(edit)edit.text=area.value;}const spans=row.querySelectorAll('span');spans[0].textContent=KIND_NAMES.user;spans[1].textContent=report.claims[i].sourceIds.join(', ');changed();};row.append(area);box.append(row);}}
function renderAnswers(){const box=$('answers');box.replaceChildren();for(const a of report.answers){const label=el('label',a.question);const input=el('textarea');input.value=a.text;input.maxLength=1500;input.placeholder='Ваш ответ или «не знаю»';input.oninput=()=>{a.text=input.value;changed(true);};label.append(input);box.append(label);}}
function renderEvents(){
 const box=$('events');
 box.replaceChildren();
 let index=0;
 if(!report.events.length)box.append(el('p','Событий нет. Опишите шаги вручную в описании.','muted'));
 for(const event of report.events){
  const row=el('div',undefined,'event');
  const step=index;
  const click=event.type==='click';
  if(click)index++;
  const details=el('details');
  const heading=click ? 'Шаг '+index+' · '+(event.name?
   (event.control==='link'?'Ссылка':'Кнопка')+' «'+event.name+'»':'Клик по '+event.tag)
   : event.category==='error'?'Ошибка JavaScript':'Отклонение Promise';
  row.append(el('span','Собрано','pill'),el('strong',heading));
  if(!click)row.append(el('p',event.message || 'Текст ошибки не сохранён.','error-text'));
  details.append(el('summary',click?'Координаты, путь и время':'Позиция в коде и время'),
   el('p',actionText(event,step)),el('p',event.id,'small muted'));
  row.append(details);
  if(click){
   const label=el('label',event.name?'Ваше уточнение к шагу (необязательно)':'Что вы сделали на этом шаге?');
   const input=el('input');input.value=report.labels[event.id]||'';input.maxLength=400;
   input.placeholder='Например: выбрал две лампы';
   input.oninput=()=>{report.labels[event.id]=input.value;changed(true);};
   label.append(input);row.append(label);
  }
  box.append(row);
 }
}
function select(id){revision++;invalidate();report=reports[id]?normalizeTitle(structuredClone(reports[id])):null;$('empty').hidden=!!report;$('report').hidden=!report;list();if(!report)return;
 if(report.claims.length)report.claims=completeEvidence(report,report.claims);
 for(const field of ['title','description','actual','expected'])$(field).value=report[field]||'';
 $('report-heading').textContent='Баг-репорт';$('save-state').textContent='Сохранено локально';
 $('session').textContent=`Начало: ${report.session.startedAt}. ${report.session.stoppedAt?'Сбор завершён: '+report.session.stopReason:'Сбор ещё включён. Остановите его перед обработкой.'}`;
 $('page-address').textContent='Адрес в начале сбора — '+addressInfo(report.session);
 $('environment').textContent=coverage(report.session)+(report.session.environment?'\n'+JSON.stringify(report.session.environment,null,2):'');
 for(const key of ['opened','repeated','compared'])$(key).checked=!!report.manual[key];$('reproduction').value=report.manual.status;$('repro-comment').value=report.manual.comment;
 $('screenshot').hidden=!report.screenshot;$('no-screenshot').hidden=!!report.screenshot;if(report.screenshot)$('screenshot').src=report.screenshot.dataUrl;else $('screenshot').removeAttribute('src');
 renderEvents();renderAnswers();renderClaims();renderMarkdown();history.replaceState(null,'',`?id=${encodeURIComponent(report.id)}`);
}
async function refresh(){await save();const s=await worker('STATE');reports=s.reports;const requested=new URL(location.href).searchParams.get('id');select(report?.id||requested||s.lastReportId);}
async function prepare(mode){
 if(!report.description.trim())throw new Error('Добавьте описание проблемы; пустой текст и пробелы не отправляются.');
 const state=await worker('STATE');if(state.active?.reportId===report.id)throw new Error('Сначала остановите сбор через значок ClearBug и обновите отчёт.');
 await save();await health();const sources=sourcesFor(report);const currentId=report.id;const signature=JSON.stringify(sources);const response=await request('/api/preview',{mode,sources});
 if(report.id!==currentId||JSON.stringify(sourcesFor(report))!==signature)throw new Error('Сведения изменились. Подготовьте новый просмотр.');
 preview={...response,mode,sources,signature,revision,reportId:report.id};$('payload').textContent=JSON.stringify(response.payload,null,2);$('preview-info').textContent=`Модель: ${response.payload.model}. Действует до ${new Date(response.expiresAt).toLocaleTimeString('ru-RU')}.`;$('consent').checked=false;$('send').disabled=true;$('preview').hidden=false;$('preview').scrollIntoView({behavior:'smooth',block:'start'});message('Запрос подготовлен локально. В OpenAI ничего не отправлено.');
}
async function send(){
 if(!preview||!$('consent').checked)throw new Error('Сначала просмотрите и подтвердите запрос.');
 if(preview.reportId!==report.id||preview.revision!==revision||preview.signature!==JSON.stringify(sourcesFor(report))){invalidate();throw new Error('Данные изменились. Нужен новый просмотр.');}
 const pending=preview;invalidate();message('Запрос отправлен. Ожидаем ответ модели…');const response=await request('/api/send',{previewId:pending.previewId,confirmed:true});
 if(report.id!==pending.reportId||revision!==pending.revision||JSON.stringify(sourcesFor(report))!==pending.signature)throw new Error('Исходные сведения изменились во время запроса. Ответ не применён; подготовьте новый просмотр.');
 if(pending.mode==='questions'){
  const questions=response.result?.questions;if(!Array.isArray(questions))throw new Error('Модель не вернула вопросы.');
  const previous=report.answers.filter(a=>a.text.trim());report.answers=[...previous,...questions.slice(0,Math.max(0,6-previous.length)).map(q=>({id:`answer-${crypto.randomUUID()}`,question:String(q.text).slice(0,300),text:''}))];renderAnswers();message(questions.length?'Ответьте на вопросы. Затем подготовьте новый запрос для отчёта.':'Модель не задала дополнительных вопросов. Проверьте полноту сведений самостоятельно.');
 }else{
  applyAIClaims(report,response.result?.claims,pending.sources);$('title').value=report.title;renderClaims();list();
 }
 report.aiMeta={model:response.model,requestId:response.requestId,at:new Date().toISOString()};await save();renderMarkdown();
 if(pending.mode==='report' && report.id===pending.reportId && revision===pending.revision)message('Получен ИИ-черновик. Проверьте утверждения и источники; воспроизведение ещё не подтверждено.');
 health().catch(()=>{});
}
let titleEditId=null;
$('title').oninput=()=>{titleEditId=reviseTitle(report,$('title').value,titleEditId);renderClaims();changed();};
for(const field of ['description','actual','expected'])$(field).oninput=()=>{report[field]=$(field).value;changed(true);};
for(const key of ['opened','repeated','compared'])$(key).onchange=()=>{report.manual[key]=$(key).checked;changed();};
$('reproduction').onchange=()=>{report.manual.status=$('reproduction').value;report.manual.checkedAt=report.manual.status==='not_checked'?null:new Date().toISOString();changed();};$('repro-comment').oninput=()=>{report.manual.comment=$('repro-comment').value;changed();};
$('questions').onclick=()=>run(()=>prepare('questions'));$('generate').onclick=()=>run(()=>prepare('report'));$('consent').onchange=()=>{$('send').disabled=!$('consent').checked;};$('send').onclick=()=>run(send);$('cancel').onclick=()=>{invalidate();message('Отправка отменена.');};
$('manual-draft').onclick=()=>run(async()=>{invalidate();clearDraft(report);report.claims=manualClaims(report);syncTitle(report);$('title').value=report.title;renderClaims();list();await save();renderMarkdown();message('Создан ручной черновик. ИИ не вызывался.');});
$('save').onclick=()=>run(async()=>{await save();list();message('Отчёт сохранён локально.');});$('refresh').onclick=()=>run(refresh);$('health').onclick=()=>run(async()=>{await health();message('Состояние сервера обновлено.');});
$('delete').onclick=()=>run(async()=>{if(!confirm('Удалить этот локальный отчёт и скриншот?'))return;clearTimeout(timer);await saving.catch(()=>{});await worker('DELETE',{reportId:report.id});report=null;history.replaceState(null,'','editor.html');await refresh();});
$('export').onclick=()=>run(async()=>{await save();const folder=`ClearBug/${report.id}`;if(report.screenshot)await chrome.downloads.download({url:report.screenshot.dataUrl,filename:`${folder}/${report.id}.png`,conflictAction:'overwrite',saveAs:false});const url=URL.createObjectURL(new Blob([markdown(report)],{type:'text/markdown;charset=utf-8'}));try{await chrome.downloads.download({url,filename:`${folder}/${report.id}.md`,conflictAction:'overwrite',saveAs:false});setTimeout(()=>URL.revokeObjectURL(url),60000);}catch(e){URL.revokeObjectURL(url);throw e;}message('Экспорт начат. Markdown и снимок сохраняются рядом в папке Загрузки/ClearBug. Проверьте завершение загрузок.');});
$('extension-config').textContent=`CLEARBUG_EXTENSION_ID=${chrome.runtime.id}`;
refresh().catch(e=>message(e.message,true));health().catch(()=>{});
window.addEventListener('beforeunload',event=>{if(timer&&$('save-state').textContent!=='Сохранено локально'){event.preventDefault();event.returnValue='';}});
