const $=id=>document.getElementById(id);let snapshot,tab;
async function message(type,extra={}){const r=await chrome.runtime.sendMessage({type,...extra});if(!r.ok)throw new Error(r.error);return r.data;}
async function refresh(){[tab]=await chrome.tabs.query({active:true,currentWindow:true});snapshot=await message('STATE');const active=snapshot.active;const report=snapshot.reports[snapshot.lastReportId];$('status').textContent=active?`Сбор включён${active.tabId===tab?.id?' в этой вкладке':' в другой вкладке'}.`:'Сбор выключен. Ничего не записывается.';$('start').disabled=!!active;$('stop').disabled=!active;$('capture').disabled=!!active||!report||report.session.tabId!==tab?.id||!$('safe-shot').checked;}
async function run(fn){$('error').textContent='';try{await fn();await refresh();}catch(e){$('error').textContent=e.message;}}
$('start').onclick=()=>run(()=>message('START',{tabId:tab.id}));$('stop').onclick=()=>run(()=>message('STOP'));$('safe-shot').onchange=refresh;
$('capture').onclick=()=>run(async()=>{await message('CAPTURE',{reportId:snapshot.lastReportId,tabId:tab.id});$('status').textContent='Снимок сохранён локально.';});
$('editor').onclick=()=>run(async()=>{await message('OPEN',{reportId:snapshot?.lastReportId});window.close();});
refresh().catch(e=>$('error').textContent=e.message);
