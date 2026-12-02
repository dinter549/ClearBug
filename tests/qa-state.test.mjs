import test from 'node:test';
import assert from 'node:assert/strict';
import {newReport,reviseTitle,markdown} from '../extension/model.mjs';

// Execute the actual background message handler with in-memory Chrome storage.
// This is a unit/integration harness, not a browser or persistence-after-restart test.
const id='abcdefghijklmnopabcdefghijklmnop';
const originalDate='2026-12-01T12:00:00.000Z';
const report=newReport('qa-report',7,'http://127.0.0.1:4318',{language:'ru'},originalDate);
report.session.stoppedAt=originalDate;
report.manual={opened:true,repeated:true,compared:true,status:'reproduced',comment:'Первоначальная ручная проверка',checkedAt:originalDate};
let local={reports:{[report.id]:report},lastReportId:report.id};
let listener;
globalThis.chrome={
 storage:{
  local:{setAccessLevel:async()=>{},get:async keys=>structuredClone(Object.fromEntries(keys.map(k=>[k,local[k]]))),set:async value=>{local={...local,...structuredClone(value)};}},
  session:{get:async()=>({}),remove:async()=>{},set:async()=>{}}
 },
 runtime:{id,getURL:p=>`chrome-extension://${id}/${p}`,onMessage:{addListener:fn=>{listener=fn;}}},
 tabs:{onUpdated:{addListener:()=>{}},onRemoved:{addListener:()=>{}}},
 action:{setBadgeText:async()=>{}}
};
await import('../extension/background.mjs');
const send=(type,extra={})=>new Promise((resolve,reject)=>{
 listener({type,...extra},{id,url:`chrome-extension://${id}/editor.html`},result=>result.ok?resolve(result.data):reject(new Error(result.error)));
});

test('QA: ordinary report save preserves the actual manual verification timestamp',async()=>{
 const before=await send('STATE');
 const saved=await send('UPDATE',{reportId:report.id,patch:{description:'Исправлена формулировка описания',manual:before.reports[report.id].manual}});
 assert.equal(saved.manual.checkedAt,originalDate);
 assert.equal(saved.manual.status,'reproduced');
});

test('QA: a changed manual result records a new time, then not_checked clears it',async()=>{
 const before=await send('STATE');
 const changed=await send('UPDATE',{reportId:report.id,patch:{manual:{...before.reports[report.id].manual,status:'not_reproduced',comment:'Повторный прогон не воспроизвёл дефект'}}});
 assert.notEqual(changed.manual.checkedAt,originalDate);
 assert.ok(Number.isFinite(Date.parse(changed.manual.checkedAt)));
 const cleared=await send('UPDATE',{reportId:report.id,patch:{manual:{...changed.manual,status:'not_checked'}}});
 assert.equal(cleared.manual.checkedAt,null);
});

test('QA: ordinary extension commands are rejected from a content-script sender',async()=>{
 const result=await new Promise(resolve=>listener({type:'STATE'},{id,url:'http://127.0.0.1:4318/demo/',tab:{id:7},frameId:0},resolve));
 assert.equal(result.ok,false);
 assert.match(result.error,/интерфейсу ClearBug/);
});
test('QA: pruning edit history retains the referenced manual title and exports its provenance',async()=>{
 const r=(await send('STATE')).reports[report.id];reviseTitle(r,'Ручной заголовок с давним источником');
 const titleSource=r.titleEvidence.sourceIds[0];
 for(let i=0;i<110;i++)r.edits.push({id:`edit-unused-${i}`,kind:'user',text:`Поздняя правка ${i}`,at:originalDate});
 const saved=await send('UPDATE',{reportId:r.id,patch:r});
 assert.equal(saved.title,r.title);assert.equal(saved.titleEvidence.manual,true);assert.equal(saved.edits.length,100);
 assert.equal(saved.edits.find(e=>e.id===titleSource).text,r.title);assert.ok(markdown(saved).includes(titleSource));
});
