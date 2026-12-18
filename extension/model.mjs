import {addressInfo,coverage,collectionOptions} from './collection.mjs';
export const SECTION_NAMES = {title:'Заголовок',summary:'Описание',steps:'Шаги',actual:'Фактический результат',expected:'Ожидаемый результат',environment:'Окружение',errors:'Ошибки JavaScript',unknown:'Неизвестные сведения'};
export const KIND_NAMES = {collected:'Собрано',user:'Сообщено пользователем',unknown:'Неизвестно'};
export const LIMITS={events:40,reports:30,text:4000};
export const cleanText=(value,max=LIMITS.text)=>String(value??'').slice(0,max);
export function safeOrigin(value){try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)?u.origin:null;}catch{return null;}}
export function newReport(id,tabId,origin,environment,at=new Date().toISOString()){
 return {id,createdAt:at,updatedAt:at,title:'Новый баг-репорт',description:'',actual:'',expected:'',labels:{},answers:[],claims:[],edits:[],events:[],screenshot:null,session:{tabId,origin,startedAt:at,stoppedAt:null,stopReason:null,environment},manual:{opened:false,repeated:false,compared:false,status:'not_checked',comment:'',checkedAt:null}};
}
function stepText(event,index){
 const object=event.name ? (event.control==='link'?'ссылке':'кнопке')+' «'+event.name+'» ('+event.tag+')' : event.tag;
 return `Шаг ${index+1}: клик по ${object}`;
}
export function actionText(event,index){
 if(event.type==='click')return `${stepText(event,index)}, путь ${event.path}, координаты (${event.x}, ${event.y}), время ${event.at}`;
 return `${event.category==='unhandledrejection'?'Необработанное отклонение Promise':'Необработанная ошибка JavaScript'}; строка ${event.line??'неизвестна'}, столбец ${event.column??'неизвестен'}; ${event.at}. ${event.message?'Сообщение страницы «'+event.message+'».':'Текст не сохранён.'} Причина не установлена.`;
}
export function sourcesFor(report){
 const env=report.session.environment;
 const sources=[{id:'environment',kind:env?'collected':'unknown',text:env?JSON.stringify(env):'Сбор окружения отключён.'},
  {id:'url',kind:'collected',text:'Адрес при запуске сбора: '+addressInfo(report.session)}];
 let step=0;
 for(const event of report.events){sources.push({id:event.id,kind:'collected',text:actionText(event,event.type==='click'?step++:0)});if(report.labels[event.id]?.trim())sources.push({id:`label-${event.id}`,kind:'user',text:`Пользовательская подпись к ${event.id}: ${cleanText(report.labels[event.id],400)}`});}
 for(const key of ['description','actual','expected'])sources.push({id:key,kind:report[key]?.trim()?'user':'unknown',text:report[key]?.trim()?cleanText(report[key]):`${SECTION_NAMES[key==='description'?'summary':key]}: неизвестно; пользователь не сообщил.`});
 for(const a of report.answers.slice(0,6))if(a.text?.trim())sources.push({id:a.id,kind:'user',text:`Вопрос: ${cleanText(a.question,300)}\nОтвет: ${cleanText(a.text,1500)}`});
 if(!report.events.length)sources.push({id:'no-events',kind:'unknown',text:'Автоматических событий нет. Шаги нужно сообщить вручную.'});
 sources.push({id:'coverage',kind:'unknown',text:coverage(report.session)+' Значения полей, стек и сетевой трафик не записываются. Воспроизведение проверяет человек.'});
 if(sources.length>100)throw new Error('Слишком много источников. Ограничьте сессию 40 действиями с подписями.');
 return sources;
}
export function verifyClaims(claims,sources){
 if(!Array.isArray(claims))throw new Error('Модель не вернула список пунктов.');
 const ids=new Map(sources.map(s=>[s.id,s]));
 return claims.map(c=>{
  if(!Object.hasOwn(SECTION_NAMES,c.section)||!Object.hasOwn(KIND_NAMES,c.kind)||typeof c.text!=='string'||!Array.isArray(c.sourceIds))throw new Error('Неверная структура пункта модели.');
  if(c.kind==='unknown'&&c.sourceIds.length)throw new Error('Неизвестный пункт не должен иметь доказательных ссылок.');
  if(c.kind!=='unknown'&&!c.sourceIds.length)throw new Error('Пункт модели не имеет источника.');
  if(c.sourceIds.some(id=>!ids.has(id)))throw new Error('Модель сослалась на несуществующий источник.');
  if(c.kind==='collected'&&c.sourceIds.some(id=>ids.get(id).kind!=='collected'))throw new Error('Ответ пользователя нельзя выдавать за собранный факт.');
  if(c.kind!=='unknown'&&c.sourceIds.some(id=>ids.get(id).kind==='unknown'))throw new Error('Неизвестный источник не подтверждает факт.');
  if(c.kind==='user'&&!c.sourceIds.some(id=>ids.get(id).kind==='user'))throw new Error('Утверждение пользователя не имеет пользовательского источника.');
  return {section:c.section,text:cleanText(c.text),kind:c.kind,sourceIds:[...c.sourceIds]};
 });
}
function environmentText(env){
 if(!env)return '';
 const {userAgent,platform,language,viewport}=env;
 return [
  userAgent && 'Браузер (User-Agent) — '+userAgent,
  platform && 'Платформа — '+platform,
  language && 'Язык — '+language,
  viewport?.width && viewport?.height && `Область просмотра — ${viewport.width} × ${viewport.height} пикселей`
 ].filter(Boolean).join('\n');
}

// Fill only missing or entirely unknown sections. Existing edits and model
// summaries keep their own wording and source IDs, including on re-export.
export function completeEvidence(report,claims){
 const options=collectionOptions(report.session.options);
 const sections={steps:[],environment:[],errors:[]};
 const collected=(text,id)=>({text,kind:'collected',sourceIds:[id]});
 let step=0;
 for(const event of report.events){
  if(event.type==='click'){
   sections.steps.push(collected(stepText(event,step++),event.id));
   const label=report.labels[event.id]?.trim();
   if(label)sections.steps.push({text:`Уточнение к шагу ${step} — ${label}`,kind:'user',sourceIds:['label-'+event.id]});
  }else if(event.type==='error'){
   sections.errors.push(collected(actionText(event),event.id));
  }
 }
 const env=environmentText(report.session.environment);
 if(env)sections.environment.push(collected(cleanText(env),'environment'));
 const missing={
  steps:options.clicks?'Клики не зафиксированы.':'Сбор кликов отключён.',
  environment:options.environment?'Сведения об окружении недоступны.':'Сбор окружения отключён.',
  errors:options.errors?'Во время сбора ошибки JavaScript не зафиксированы.':'Сбор ошибок JavaScript отключён.'
 };
 let result=[...claims];
 for(const [section,items] of Object.entries(sections)){
  const existing=claims.filter(c=>c.section===section);
  if(existing.some(c=>c.kind!=='unknown'))continue;
  if(!items.length){
   if(existing.length)continue;
   items.push({text:missing[section],kind:'unknown',sourceIds:[]});
  }
  result=result.filter(c=>c.section!==section);
  result.push(...items.map(item=>({section,...item})));
 }
 const order=Object.keys(SECTION_NAMES);
 return result.sort((a,b)=>order.indexOf(a.section)-order.indexOf(b.section));
}
export function manualClaims(report){
 const claims=['description','actual','expected'].map(key=>({section:key==='description'?'summary':key,text:report[key]?.trim()||'Неизвестно: пользователь не сообщил.',kind:report[key]?.trim()?'user':'unknown',sourceIds:report[key]?.trim()?[key]:[]}));
 return completeEvidence(report,claims);
}
const DEFAULT_TITLE='Новый баг-репорт';
const titleText=value=>cleanText(value,200).replace(/[\r\n]/g,' ');
export const reportTitle=report=>report.title||'Баг-репорт ClearBug';
// report.title is canonical; claims.title is only its projection. Metadata lives
// separately so clearing/regenerating a draft cannot lose a manual title.
export function syncTitle(report){
 const title={section:'title',text:report.title,...report.titleEvidence};delete title.manual;
 if(report.claims.length)report.claims=[title,...report.claims.filter(c=>c.section!=='title')];
}
export function normalizeTitle(report){
 if(!report.titleEvidence){
  const old=report.claims.find(c=>c.section==='title');
  if(old&&(!report.title||report.title===DEFAULT_TITLE)){
   report.title=titleText(old.text);report.titleEvidence={kind:old.kind,sourceIds:[...old.sourceIds],manual:old.sourceIds.some(id=>id.startsWith('edit-'))};
  }else if(report.title&&report.title!==DEFAULT_TITLE){
   // Older versions only changed report.title through manual entry. Preserve a
   // conflicting old claim (and its evidence) instead of silently discarding it.
   if(old&&old.text!==report.title){const all=[...sourcesFor(report),...(report.aiSources||[]),...report.edits];report.titleHistory=[...(report.titleHistory||[]),{claim:structuredClone(old),sources:all.filter(s=>old.sourceIds.includes(s.id))}];}
   const id=`edit-${crypto.randomUUID()}`;report.edits.push({id,kind:'user',text:report.title,at:new Date().toISOString()});
   report.titleEvidence={kind:'user',sourceIds:[id],manual:true};
  }else report.titleEvidence={kind:'unknown',sourceIds:[],manual:false};
 }
 report.title=titleText(report.title);syncTitle(report);return report;
}
export function reviseTitle(report,text,editId=null){
 normalizeTitle(report);const value=titleText(text);
 if(value===report.title)return report.titleEvidence.sourceIds[0]||null;
 let edit=editId&&report.edits.find(e=>e.id===editId&&report.titleEvidence.sourceIds.includes(editId));
 if(!edit){edit={id:`edit-${crypto.randomUUID()}`,kind:'user',at:new Date().toISOString()};report.edits.push(edit);}
 edit.text=value;report.title=value;report.titleEvidence={kind:'user',sourceIds:[edit.id],manual:true};syncTitle(report);return edit.id;
}
export function applyAIClaims(report,claims,sources){
 normalizeTitle(report);const checked=verifyClaims(claims,sources),title=checked.find(c=>c.section==='title');
 if(title&&!report.titleEvidence.manual){report.title=titleText(title.text);report.titleEvidence={kind:title.kind,sourceIds:[...title.sourceIds],manual:false};}
 // If the model left a section unknown, keep its previously edited version.
 for(const section of ['steps','environment','errors']){
  if(checked.some(c=>c.section===section && c.kind!=='unknown'))continue;
  const previous=report.claims.filter(c=>c.section===section);
  if(!previous.some(c=>c.sourceIds.some(id=>id.startsWith('edit-'))))continue;
  for(let i=checked.length-1;i>=0;i--)if(checked[i].section===section)checked.splice(i,1);
  checked.push(...previous);
 }
 report.claims=completeEvidence(report,checked);report.aiSources=structuredClone(sources);syncTitle(report);
}
export function clearDraft(report){
 normalizeTitle(report);if(!report.titleEvidence.manual){report.title=DEFAULT_TITLE;report.titleEvidence={kind:'unknown',sourceIds:[],manual:false};}
 report.claims=[];report.aiSources=[];
}
export function reviseClaim(report,index,text){
 const current=report.claims[index];if(!current||text===current.text)return;
 if(current.section==='title'){reviseTitle(report,text);return;}
 const id=`edit-${crypto.randomUUID()}`;report.edits.push({id,kind:'user',text:cleanText(text),at:new Date().toISOString()});
 report.claims[index]={...current,text:cleanText(text),kind:'user',sourceIds:[id]};
}
const escapeMD=v=>String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/([\\`*_\[\]#])/g,'\\$1');
export function markdown(report){
 report=normalizeTitle(structuredClone(report));
 const titleEvidence=report.titleEvidence;
 const lines=[`# ${escapeMD(reportTitle(report))}`,'',`_Происхождение заголовка: ${KIND_NAMES[titleEvidence.kind]}; ${titleEvidence.sourceIds.length?'источники: '+titleEvidence.sourceIds.map(escapeMD).join(', '):'источника нет'}._`,'',`ClearBug · Trace · ${report.id}`,`Создан: ${report.createdAt}`,'','## Источники и границы','Адрес при запуске сбора: '+escapeMD(addressInfo(report.session)),coverage(report.session),'Подписи элементов получены со страницы, уточнения и ответы вводит пользователь. Вывод модели требует проверки.',''];
 const sources=[...sourcesFor(report),...(report.aiSources??[]),...report.edits];
 const unique=[...new Map(sources.map(s=>[s.id,s])).values()];
 const claims=report.claims.length?completeEvidence(report,report.claims):manualClaims(report);
 for(const [section,title]of Object.entries(SECTION_NAMES)){
  if(section==='title')continue;
  lines.push(`## ${title}`);
  const matching=claims.filter(c=>c.section===section);
  if(!matching.length)lines.push('Неизвестно: раздел не заполнен.');
  for(const c of matching)lines.push(`${escapeMD(c.text)}\n\n_Происхождение: ${KIND_NAMES[c.kind]}${c.sourceIds.length?'; источники: '+c.sourceIds.map(escapeMD).join(', '):'; источника нет'}._`);
  lines.push('');
 }
 lines.push('## Записанные действия');let step=0;
 for(const e of report.events){lines.push(`- ${escapeMD(actionText(e,e.type==='click'?step++:0))} [${e.id}]`);if(report.labels[e.id])lines.push(`  Пользовательская подпись: ${escapeMD(report.labels[e.id])} [label-${e.id}]`);}
 if(!report.events.length)lines.push('События не собирались. Уточните шаги вручную.');
 lines.push('','## Ручная проверка воспроизведения');
 for(const [key,label]of [['opened','Адрес и окружение проверены'],['repeated','Шаги повторены'],['compared','Фактический результат сопоставлен']])lines.push(`- [${report.manual[key]?'x':' '}] ${label}`);
 lines.push(`Итог пользователя: ${{not_checked:'Не проверено',reproduced:'Воспроизведено',not_reproduced:'Не воспроизведено'}[report.manual.status]||'Не проверено'}.`, `Дата ручной отметки: ${report.manual.checkedAt||'не указана'}.`,escapeMD(report.manual.comment),'','## Скриншот',report.screenshot?`![Локальный скриншот](${report.id}.png)\nСнимок остаётся локальным. Возможен отражённый текст вне скрытых полей.`:'Снимок отсутствует.','', '## Справочник источников');
 for(const s of unique)lines.push(`### ${s.id} — ${KIND_NAMES[s.kind]}`,escapeMD(s.text),'');
 for(const item of report.titleHistory||[])lines.push('## Прежний несогласованный заголовок (архив)',escapeMD(item.claim.text),`Происхождение: ${KIND_NAMES[item.claim.kind]}; источники: ${item.claim.sourceIds.map(escapeMD).join(', ')||'нет'}.`,...item.sources.map(s=>`${escapeMD(s.id)}: ${escapeMD(s.text)}`),'');
 return lines.join('\n')+'\n';
}
