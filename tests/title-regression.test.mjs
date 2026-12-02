import test from 'node:test';
import assert from 'node:assert/strict';
import {newReport,normalizeTitle,reviseTitle,reviseClaim,applyAIClaims,clearDraft,sourcesFor,markdown,reportTitle} from '../extension/model.mjs';
const fixture=()=>{const r=newReport('title-test',1,'https://example.test',{});r.description='После + сумма 2500 вместо 2400';return r;};
const generated=text=>[{section:'title',text,kind:'user',sourceIds:['description']},{section:'actual',text:'2500',kind:'user',sourceIds:['description']}];
function assertTitle(r,title){assert.equal(r.title,title);assert.equal(reportTitle(r),title);assert.equal(r.claims.find(c=>c.section==='title')?.text,title);assert.equal(markdown(r).split('\n')[0],`# ${title}`);}

test('title: AI draft, claim edit and top-field edit agree with Markdown and keep sources',()=>{
 const r=fixture();applyAIClaims(r,generated('Неверная сумма'),sourcesFor(r));assertTitle(r,'Неверная сумма');
 assert.deepEqual(r.titleEvidence,{kind:'user',sourceIds:['description'],manual:false});
 reviseClaim(r,0,'Два товара посчитаны неверно');assertTitle(r,'Два товара посчитаны неверно');
 const edit=r.edits.find(e=>e.id===r.titleEvidence.sourceIds[0]);assert.equal(edit.text,r.title);assert.equal(r.titleEvidence.manual,true);
 assert.match(markdown(r),new RegExp(`источники: ${edit.id}`));
 reviseTitle(r,'Ручной заголовок сверху');assertTitle(r,'Ручной заголовок сверху');assert.equal(r.titleEvidence.kind,'user');
 assert.ok(r.aiSources.some(s=>s.id==='description'));assert.equal(edit.text,'Два товара посчитаны неверно');
});
test('title: manual override survives regeneration, source changes and reopening serialized data',()=>{
 const r=fixture();applyAIClaims(r,generated('Первый ИИ заголовок'),sourcesFor(r));reviseTitle(r,'Мой заголовок');const evidence=structuredClone(r.titleEvidence);
 applyAIClaims(r,generated('Новый ИИ заголовок'),sourcesFor(r));assertTitle(r,'Мой заголовок');assert.deepEqual(r.titleEvidence,evidence);
 clearDraft(r);assert.equal(r.title,'Мой заголовок');assert.deepEqual(r.titleEvidence,evidence);
 const restored=normalizeTitle(JSON.parse(JSON.stringify(r)));applyAIClaims(restored,generated('Третий ИИ заголовок'),sourcesFor(restored));assertTitle(restored,'Мой заголовок');
});
test('title: generated titles may change until user edits; stale source drafts are cleared',()=>{
 const r=fixture();applyAIClaims(r,generated('Первый'),sourcesFor(r));applyAIClaims(r,generated('Второй'),sourcesFor(r));assertTitle(r,'Второй');
 clearDraft(r);assert.equal(r.title,'Новый баг-репорт');assert.deepEqual(r.titleEvidence,{kind:'unknown',sourceIds:[],manual:false});
});
test('title: legacy claim-only edit is recovered; conflicting explicit title is retained with archive',()=>{
 const r=fixture();r.edits=[{id:'edit-legacy',kind:'user',text:'Старая ручная правка'}];r.claims=[{section:'title',text:'Старая ручная правка',kind:'user',sourceIds:['edit-legacy']}];
 normalizeTitle(r);assertTitle(r,'Старая ручная правка');assert.equal(r.titleEvidence.manual,true);
 const conflict=fixture();conflict.title='Старый верхний заголовок';conflict.claims=generated('Старый ИИ заголовок');normalizeTitle(conflict);assertTitle(conflict,'Старый верхний заголовок');
 assert.equal(conflict.titleHistory[0].claim.text,'Старый ИИ заголовок');assert.match(markdown(conflict),/Прежний несогласованный заголовок/);
 const edits=conflict.edits.length;normalizeTitle(conflict);assert.equal(conflict.edits.length,edits);assert.equal(conflict.titleHistory.length,1);
});
test('title: matching legacy header and AI title still preserve the manually entered header',()=>{
 const r=fixture();r.title='Совпадающий заголовок';r.claims=generated(r.title);normalizeTitle(r);
 assert.equal(r.titleEvidence.manual,true);applyAIClaims(r,generated('Попытка замены'),sourcesFor(r));assertTitle(r,'Совпадающий заголовок');
});
