(() => {
  globalThis.__clearbugCollector?.stop();
  const config = globalThis.__clearbugConfig;
  if (!config) return;
  const {options, sessionId, eventName} = config;
  const send = event => chrome.runtime.sendMessage({type:'EVENT', sessionId, event}).catch(()=>{});
  const fields = 'input,textarea,select,option,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="searchbox"]';
  const excluded = fields+',script,style,template,noscript,iframe,canvas,video,object,embed';
  const controls = 'button,a[href],[role="button"],[role="link"]';

  function pathFor(el) {
    const parts=[];
    for (let i=0; el && i<6; i++, el=el.parentElement) {
      const tag=el.tagName.toLowerCase();
      if (!/^[a-z0-9]+$/.test(tag)) break;
      let index=1;
      for(let prev=el.previousElementSibling;prev;prev=prev.previousElementSibling)
        if(prev.tagName===el.tagName) index++;
      parts.unshift(tag+':nth-of-type('+index+')');
    }
    return parts.join(' > ');
  }

  // Read only short captions. Do not follow href, arbitrary ancestors, values or form fields.
  function visibleText(el) {
    if (!el || el.closest(excluded+', [hidden], [aria-hidden="true"]') || el.querySelector(excluded)) return '';
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    let value='',count=0;
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      if (++count>24 || node.length>80) return '';
      const parent=node.parentElement;
      if (parent.closest('[hidden],[aria-hidden="true"]') || !parent.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
      value+=node.data+' ';
      if(value.length>104) return '';
    }
    return value.replace(/\s+/g,' ').trim();
  }
  function caption(el) {
    if (el.closest(excluded) || el.querySelector(excluded)) return '';
    const aria=el.getAttribute('aria-label')?.trim();
    if (aria) return aria;
    const ref=el.getAttribute('aria-labelledby')?.trim();
    if (ref && ref.length<=160) {
      const ids=ref.split(/\s+/);
      if(ids.length<=3){
        const parts=ids.map(id=>visibleText(document.getElementById(id)));
        if(parts.every(Boolean)) return parts.join(' ');
      }
    }
    return visibleText(el) || el.getAttribute('title')?.trim() || '';
  }
  function click(e) {
    if (!e.isTrusted || !(e.target instanceof Element) || e.target.getRootNode()!==document) return;
    const button=options.names && e.target.closest(controls);
    const el=button || e.target;
    const path=pathFor(el);
    if(!path) return;
    const event={type:'click',tag:el.tagName.toLowerCase(),path,x:Math.round(e.clientX),y:Math.round(e.clientY)};
    if(button && !e.target.closest(excluded) && e.composedPath()[0]===e.target){
      const name=caption(button);
      if(name && name.length<=80){
        event.name=name;
        event.control=button.matches('[role="link"],a[href]:not([role="button"])')?'link':'button';
      }
    }
    send(event);
  }
  function error(e) {
    if(typeof e.detail!=='string' || e.detail.length>2048) return;
    try {
      const value=JSON.parse(e.detail);
      if (!['error','unhandledrejection'].includes(value.category)) return;
      const event={type:'error',category:value.category,line:value.line,column:value.column};
      if(options.messages && typeof value.message==='string' && value.message.length<=240) event.message=value.message;
      send(event);
    } catch { /* Ignore malformed page events. */ }
  }
  if(options.clicks) document.addEventListener('click',click,true);
  if(options.errors) window.addEventListener(eventName,error);
  globalThis.__clearbugCollector={stop(){
    document.removeEventListener('click',click,true);
    window.removeEventListener(eventName,error);
    delete globalThis.__clearbugCollector;
    delete globalThis.__clearbugConfig;
  }};
})();
