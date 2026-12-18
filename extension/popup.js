const $=id=>document.getElementById(id);
const preferences=Array.from($('options').elements);
let snapshot,tab,busy=false;
async function message(type,extra={}){
  const r=await chrome.runtime.sendMessage({type,...extra});
  if(!r.ok) throw new Error(r.error);
  return r.data;
}
function render(){
  if(!snapshot) return;
  const {active,options,reports,lastReportId}=snapshot;
  const report=reports[lastReportId];
  $('status').textContent=active
    ? 'Сбор включён '+(active.tabId===tab.id?'в этой вкладке.':'в другой вкладке.')
    : 'Сбор выключен. Ничего не записывается.';
  $('start').disabled=busy || !!active;
  $('stop').disabled=busy || !active;
  $('options').disabled=busy || !!active;
  if(!busy) for(const field of preferences) field.checked=options[field.name];
  $('options').elements.names.disabled=!options.clicks;
  $('options').elements.messages.disabled=!options.errors;
  $('option-count').textContent=Object.values(options).filter(Boolean).length+' из 6';
  const extras=[options.names && 'подписи',options.pathname && 'путь',options.messages && 'текст ошибок'].filter(Boolean);
  $('extra-state').hidden=!extras.length;
  $('extra-state').textContent='Дополнительно — '+extras.join(', ')+'.';
  $('capture').disabled=busy || !!active || !report || report.session.tabId!==tab.id || !$('safe-shot').checked;
}
async function refresh(){
  [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  snapshot=await message('STATE');
  render();
}
async function run(fn){
  if(busy) return;
  $('error').textContent='';
  busy=true;
  render();
  try{await fn();await refresh();}
  catch(e){$('error').textContent=e.message;}
  finally{busy=false;render();}
}
$('options').onchange=()=>{
  const options=Object.fromEntries(preferences.map(field=>[field.name,field.checked]));
  run(()=>message('SET_OPTIONS',{options}));
};
$('start').onclick=()=>run(async()=>{
  await message('START',{tabId:tab.id});
  $('safe-shot').checked=false;
  document.querySelector('.settings').open=false;
});
$('stop').onclick=()=>run(()=>message('STOP'));
$('safe-shot').onchange=render;
$('capture').onclick=async()=>{
  await run(()=>message('CAPTURE',{reportId:snapshot.lastReportId,tabId:tab.id}));
  if(!$('error').textContent) $('status').textContent='Снимок сохранён локально.';
};
$('editor').onclick=()=>run(async()=>{await message('OPEN',{reportId:snapshot?.lastReportId});window.close();});
refresh().catch(e=>$('error').textContent=e.message);
