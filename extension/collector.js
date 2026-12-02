(() => {
 if(globalThis.__clearbugCollector)globalThis.__clearbugCollector.stop();
 const config=globalThis.__clearbugConfig;if(!config)return;
 function pathFor(el){const parts=[];for(let i=0;el&&el.nodeType===1&&i<6;i++,el=el.parentElement){const tag=el.tagName.toLowerCase();if(!/^[a-z0-9]+$/.test(tag))return null;const siblings=el.parentElement?Array.from(el.parentElement.children).filter(x=>x.tagName===el.tagName):[el];parts.unshift(`${tag}:nth-of-type(${siblings.indexOf(el)+1})`);}return parts.join(' > ');}
 const send=event=>chrome.runtime.sendMessage({type:'EVENT',sessionId:config.sessionId,event}).catch(()=>{});
 const click=e=>{if(!e.isTrusted)return;const el=e.target;if(!(el instanceof Element)||el.getRootNode()!==document)return;const path=pathFor(el);if(!path)return;send({type:'click',tag:el.tagName.toLowerCase(),path,x:Math.round(e.clientX),y:Math.round(e.clientY),at:new Date().toISOString()});};
 const error=e=>{try{const value=JSON.parse(e.detail);if(!['error','unhandledrejection'].includes(value.category))return;send({type:'error',category:value.category,line:Number.isInteger(value.line)&&value.line>=0?Math.min(value.line,1e7):null,column:Number.isInteger(value.column)&&value.column>=0?Math.min(value.column,1e7):null,at:new Date().toISOString()});}catch{}};
 document.addEventListener('click',click,true);window.addEventListener(config.eventName,error);
 globalThis.__clearbugCollector={stop(){document.removeEventListener('click',click,true);window.removeEventListener(config.eventName,error);delete globalThis.__clearbugCollector;delete globalThis.__clearbugConfig;}};
})();
