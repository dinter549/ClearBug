import {validateResult} from '../server/protocol.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {newReport,manualClaims,applyAIClaims,verifyClaims,sourcesFor,markdown,reviseClaim} from '../extension/model.mjs';

function fixture(){
 const r=newReport('trace-shop',1,'https://shop.test',{
  platform:'MacIntel',language:'en-US',userAgent:'Mozilla/5.0 Chrome/159.0.0.0',viewport:{width:1512,height:827}
 });
 r.session.options={names:true,messages:true};
 r.description='Проверяю оформление заказа';
 const click={type:'click',tag:'button',control:'button',path:'button',x:10,y:15,at:r.createdAt};
 r.events=[
  {...click,id:'event-one',name:'Увеличить количество'},
  {...click,id:'event-two',name:'Оформить заказ'},
  {type:'error',category:'error',id:'error-one',message:'Uncaught Error: DEMO-02: checkout confirmation unavailable',line:13,column:2,at:r.createdAt}
 ];
 r.labels['event-one']='Выбрал два товара';
 return r;
}
function section(md,name){
 const body=md.split('## '+name+'\n')[1];
 assert.ok(body,name);
 return body.split('\n## ')[0];
}
function checkSections(md){
 const steps=section(md,'Шаги');
 assert.match(steps,/Шаг 1.*Увеличить количество[\s\S]*Шаг 2.*Оформить заказ/);
 assert.match(steps,/Выбрал два товара[\s\S]*Сообщено пользователем.*label-event-one/);
 assert.doesNotMatch(steps,/DEMO-02/);
 const errors=section(md,'Ошибки JavaScript');
 assert.match(errors,/DEMO-02: checkout confirmation unavailable/);
 assert.match(errors,/строка 13, столбец 2/);
 assert.match(errors,/Собрано.*error-one/);
 for(const value of ['Chrome/159','MacIntel','en-US','1512','827','environment'])assert.ok(section(md,'Окружение').includes(value),value);
}
test('Manual draft and direct export put each fact in its own section with valid sources',()=>{
 const r=fixture();
 checkSections(markdown(r));
 r.claims=manualClaims(r);
 assert.deepEqual(verifyClaims(r.claims,sourcesFor(r)),r.claims);
 checkSections(markdown(r));
 for(const section of ['actual','expected'])assert.equal(r.claims.find(c=>c.section===section).kind,'unknown');
});
test('Previously saved draft gets missing sections on export without mutating original data',()=>{
 const r=fixture();
 r.claims=[{section:'summary',kind:'user',text:'Исходное описание',sourceIds:['description']}];
 const before=structuredClone(r);
 checkSections(markdown(r));
 assert.deepEqual(r,before);
});
test('AI unknowns give way to recorded facts, leaving populated sections and manual edits intact',()=>{
 const r=fixture();
 const summary={section:'summary',text:r.description,kind:'user',sourceIds:['description']};
 applyAIClaims(r,[summary,...['errors','steps','environment'].map(section=>({section,kind:'unknown',text:'Нет данных',sourceIds:[]}))],sourcesFor(r));
 checkSections(markdown(r));
 assert.deepEqual(r.claims.find(c=>c.section==='summary'),summary);
 const i=r.claims.findIndex(c=>c.section==='errors');
 assert.equal(r.claims[i].kind,'collected');
 reviseClaim(r,i,'Моё уточнение');
 const errors=section(markdown(r),'Ошибки JavaScript');
 assert.match(errors,/Моё уточнение[\s\S]*Сообщено пользователем.*edit-/);
 assert.doesNotMatch(errors,/DEMO-02/);
 assert.match(section(markdown(r),'Записанные действия'),/DEMO-02/);
 applyAIClaims(r,[summary,{section:'errors',kind:'unknown',text:'Нет данных',sourceIds:[]}],sourcesFor(r));
 assert.equal(section(markdown(r),'Ошибки JavaScript'),errors);
});
test('Disabled categories and empty recordings are distinguished without inferring success',()=>{
 const r=newReport('empty',1,'https://shop.test',null);
 r.session.options={clicks:false,errors:false,environment:false};
 for(const name of ['Ошибки JavaScript','Шаги','Окружение'])assert.match(section(markdown(r),name),/отключён/);
 r.session.options.errors=true;
 assert.match(section(markdown(r),'Ошибки JavaScript'),/не зафиксирован/i);
});
test('Multiple errors, Promise rejection without text and unnamed clicks stay in sequence',()=>{
 const r=fixture();
 r.events.splice(1,0,{id:'error-two',type:'error',category:'unhandledrejection',at:r.createdAt});
 delete r.events[0].name;
 const md=markdown(r);
 assert.match(section(md,'Ошибки JavaScript'),/Promise[\s\S]*Текст не сохранён[\s\S]*error-two[\s\S]*DEMO-02/);
 assert.match(section(md,'Шаги'),/Шаг 1.*button[\s\S]*Шаг 2.*Оформить заказ/);
 assert.doesNotMatch(md,/undefined/);
});

test('Only sections recoverable from recorded facts can be omitted from an AI response',()=>{
 const r=fixture();
 const input={mode:'report',sources:sourcesFor(r)};
 const claims=['title','summary','actual','expected'].map(section=>({section,text:'Неизвестно',kind:'unknown',sourceIds:[]}));
 const result=validateResult({questions:[],claims},input);
 applyAIClaims(r,result.claims,input.sources);
 checkSections(markdown(r));
 for(const id of ['environment','error-one','event-one']){
  const sources=input.sources.filter(s=>!s.id.startsWith(id.split('-')[0]));
  assert.throws(()=>validateResult({questions:[],claims},{...input,sources}),{code:'INVALID_MODEL_RESULT'});
 }
 assert.throws(()=>validateResult({questions:[],claims:claims.slice(0,-1)},input),{code:'INVALID_MODEL_RESULT'});
});
