(() => {
 if(globalThis.__clearbugErrors)globalThis.__clearbugErrors.stop();
 const eventName=globalThis.__clearbugErrorChannel;if(!eventName)return;
 const dispatch=(category,line=null,column=null)=>window.dispatchEvent(new CustomEvent(eventName,{detail:JSON.stringify({category,line,column})}));
 const error=e=>{if(e instanceof ErrorEvent)dispatch('error',e.lineno,e.colno);};
 const rejection=()=>dispatch('unhandledrejection');
 window.addEventListener('error',error);window.addEventListener('unhandledrejection',rejection);
 globalThis.__clearbugErrors={stop(){window.removeEventListener('error',error);window.removeEventListener('unhandledrejection',rejection);delete globalThis.__clearbugErrors;delete globalThis.__clearbugErrorChannel;}};
})();
