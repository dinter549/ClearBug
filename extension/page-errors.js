(() => {
  globalThis.__clearbugErrors?.stop();
  const channel=globalThis.__clearbugErrorChannel;
  if(!channel) return;
  const {eventName, messages}=channel;
  function dispatch(category, line, column, message) {
    const data={category,line,column};
    if(messages && typeof message==='string' && message.length<=240) data.message=message;
    window.dispatchEvent(new CustomEvent(eventName,{detail:JSON.stringify(data)}));
  }
  function error(e) {
    if(e instanceof ErrorEvent) dispatch('error',e.lineno,e.colno,messages ? e.message : undefined);
  }
  function rejection(e) {
    let text;
    if(messages) {
      try {
        const reason=e.reason;
        if(typeof reason==='string') text=reason;
        else if(reason instanceof Error) text=Object.getOwnPropertyDescriptor(reason,'message')?.value;
      } catch { /* Do not stringify objects, run getters or read stacks. */ }
    }
    dispatch('unhandledrejection',null,null,text);
  }
  window.addEventListener('error',error);
  window.addEventListener('unhandledrejection',rejection);
  globalThis.__clearbugErrors={stop(){
    window.removeEventListener('error',error);
    window.removeEventListener('unhandledrejection',rejection);
    delete globalThis.__clearbugErrors;
    delete globalThis.__clearbugErrorChannel;
  }};
})();
