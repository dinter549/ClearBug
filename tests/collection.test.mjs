import test from 'node:test';
import assert from 'node:assert/strict';
import {collectionOptions,filteredPath,filteredText,extraEvidence} from '../extension/collection.mjs';
import {newReport,markdown,sourcesFor,actionText} from '../extension/model.mjs';
import {validateInput,makePayload} from '../server/protocol.mjs';

const all=collectionOptions({names:true,messages:true,pathname:true});
const click={type:'click',control:'button',name:'Оформить заказ'};
const error={type:'error',message:'Uncaught TypeError: Cannot read properties of undefined'};
test('Options: no opt-in by default, invalid values do not enable new sources',()=>{
  assert.deepEqual(collectionOptions(),{clicks:true,errors:true,environment:true,names:false,messages:false,pathname:false});
  assert.deepEqual(collectionOptions({names:1,pathname:'true',messages:{}}),collectionOptions());
  assert.deepEqual(extraEvidence(click),{});
  assert.deepEqual(extraEvidence(error),{});
});
test('Options: disabling a category also disables its text',()=>{
  const opts={...all,clicks:false,errors:false};
  assert.deepEqual(extraEvidence(click,opts),{});
  assert.deepEqual(extraEvidence(error,opts),{});
  assert.deepEqual(extraEvidence(click,all),{control:'button',name:click.name});
  assert.deepEqual(extraEvidence(error,all),{message:error.message});
});
test('Path: store supported readable segments only, never credentials, fragment or query',()=>{
  assert.equal(filteredPath('https://user:pass@shop.test/cart/items?token=leak#id'),'/cart/items');
  assert.equal(filteredPath('https://shop.test/корзина/'),'/корзина/');
  assert.equal(filteredPath('http://localhost:9000/'),'/');
});
test('Path: ignore unsafe identifiers and encoded separators instead of partial disclosure',()=>{
  for(const path of ['/user/123','/invite/abc','/reset-password/code','/a%2fb','/u%40mail.test','/images%3Fkey','/test%23x','/test%252Fx','/x/abcdef0123456789','/bad%','/profile/sk-private','/a/SECRET','/user/987654/overview'])
    assert.equal(filteredPath('https://shop.test'+path),'',path);
  assert.equal(filteredPath('file:///demo'),'');
});
test('Page text: discard suspicious data, stacks, links, oversized values and objects',()=>{
  for (const unsafe of ['a@example.test','Tel +7 (999) 555-12-34','Bearer xyz','Password: hidden','Ошибка токена','<br>','test?key=oops','oops https://example.test','id\n  at X','sessionId: foo','x'.repeat(241),'hidden\u202evalue','sk-proj-ABC','token: xyz','api_key: xyz',{}]){
    assert.equal(filteredText(unsafe,240),'');
    assert.deepEqual(extraEvidence({type:'error',message:unsafe},all),{});
  }
  assert.equal(filteredText('  Add   to cart  ',80),'Add to cart');
  assert.deepEqual(extraEvidence({...click,control:'input'},all),{});
});
test('Legacy reports retain generic steps and origin without any opt-in',()=>{
  const old=newReport('old',1,'https://shop.test',{language:'ru'});
  old.events=[{id:'one',type:'click',tag:'button',path:'button:nth-of-type(1)',x:3,y:9,at:old.createdAt}];
  assert.match(markdown(old),/Сбор пути выключен/);
  assert.match(actionText(old.events[0],0),/клик по button/);
});
test('Optional evidence stays distinct from a manual correction in both AI input and export',()=>{
  const r=newReport('new',1,'https://shop.test',null);
  Object.assign(r.session,{options:{...all,environment:false},pathname:'/checkout'});
  r.description='Проверяю оплату';
  r.events=[{...click,id:'event-x',tag:'button',path:'button:nth-of-type(1)',x:2,y:3,at:r.createdAt},
    {...error,id:'error-x',category:'error',at:r.createdAt}];
  r.labels['event-x']='Открыл форму';
  const sources=sourcesFor(r);
  const input=validateInput({sources,mode:'questions'});
  const request=makePayload(input,{model:'fixture',maxOutputTokens:500});
  for(const text of [request.input,markdown(r)]){
    for(const fragment of [click.name,error.message,r.labels['event-x'],'https://shop.test/checkout']) assert.ok(text.includes(fragment));
  }
  assert.equal(sources.find(x=>x.id==='environment').kind,'unknown');
  assert.equal(sources.find(x=>x.id==='event-x').kind,'collected');
  assert.equal(sources.find(x=>x.id==='label-event-x').kind,'user');
  assert.equal(r.manual.status,'not_checked');
});
