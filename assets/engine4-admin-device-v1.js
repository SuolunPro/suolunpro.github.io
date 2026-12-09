(() => {
  'use strict';
  const endpoint='https://zssourkgabcxibggwhqm.supabase.co/functions/v1/ninety-engine4-device-read-v1';
  const storageKey='ninety_engine4_scoped_device_v5',pendingKey='ninety_engine4_device_activation_v5';
  const validKey=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);
  const randomKey=()=>btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  let generation=0,verified=null,pending=null;
  const notify=state=>window.dispatchEvent(new CustomEvent('engine4-admin-device-change',{detail:{state}}));
  // Read the fragment before any page network requests. It is never sent in a
  // URL, referral, public snapshot, or GitHub source.
  if(typeof location!=='undefined'&&location.origin==='https://suolunpro.github.io'){
    const m=location.hash.match(/^#device=([A-Za-z0-9_-]{43})$/);
    if(m){
      try{sessionStorage.setItem(pendingKey,JSON.stringify({activation:m[1],token:randomKey()}))}
      finally{history.replaceState(null,'',location.pathname+location.search)}
    }
  }
  function stored(){
    try{
      const d=JSON.parse(localStorage.getItem(storageKey)||'null');
      if(validKey(d?.token)&&Number.isFinite(d.expires)&&d.expires>Date.now())return d;
      localStorage.removeItem(storageKey);
    }catch{}
    return null;
  }
  function activation(){
    try{
      const d=JSON.parse(sessionStorage.getItem(pendingKey)||'null');
      return validKey(d?.token)&&validKey(d.activation)?d:null;
    }catch{return null}
  }
  async function request(action,token,fields={}){
    if(!validKey(token))throw Error('DEVICE_DENIED');
    return fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({action,...fields}),credentials:'omit',referrerPolicy:'no-referrer',
      cache:'no-store',signal:AbortSignal.timeout(10000)});
  }
  function suspend(){
    generation++;verified=null;pending=null;notify('cleared');
  }
  function clear(){
    try{localStorage.removeItem(storageKey);sessionStorage.removeItem(pendingKey)}catch{}
    suspend();
  }
  async function verifiedToken({fresh=false}={}){
    if(pending)return pending;
    const before=generation;
    let d=stored(),a=activation();
    if(!a&&!d)throw Error('DEVICE_REQUIRED');
    if(!a&&!fresh&&verified?.token===d.token&&verified.until>Date.now())return d.token;
    const task=(async()=>{
      try{
        if(a){
          const response=await request('activate',a.token,{activation:a.activation});
          if(response.status===401||response.status===403){
            sessionStorage.removeItem(pendingKey);throw Error('DEVICE_DENIED');
          }
          if(!response.ok)throw Error('DEVICE_UNAVAILABLE');
          const data=await response.json(),expires=Date.parse(data.expires_at);
          if(before!==generation||data.status!=='authorized'||!Number.isFinite(expires)||expires<=Date.now())throw Error('DEVICE_DENIED');
          d={token:a.token,expires};localStorage.setItem(storageKey,JSON.stringify(d));sessionStorage.removeItem(pendingKey);
        }
        const response=await request('check',d.token);
        if([401,403].includes(response.status))throw Error('DEVICE_DENIED');
        if(!response.ok)throw Error('DEVICE_UNAVAILABLE');
        const data=await response.json(),expires=Date.parse(data.expires_at);
        if(before!==generation||data.status!=='authorized'||!Number.isFinite(expires)||expires<=Date.now())throw Error('DEVICE_DENIED');
        verified={token:d.token,until:Math.min(Date.now()+30000,expires)};
        return d.token;
      }catch(error){
        if(before===generation){
          verified=null;
          if(error.message==='DEVICE_DENIED')clear();else notify('unverified');
        }
        throw error;
      }
    })();
    pending=task;
    try{return await task}finally{if(pending===task)pending=null}
  }
  async function read(action,fields={}){
    if(!['fixture','handicap','featured'].includes(action))throw Error('DEVICE_DENIED');
    const token=await verifiedToken();
    const before=generation;
    const response=await request(action,token,fields);
    if(before!==generation)throw Error('DEVICE_DENIED');
    if([401,403].includes(response.status))clear();
    return response;
  }
  async function revoke(){
    const token=await verifiedToken({fresh:true});
    const response=await request('revoke',token);
    if(!response.ok||(await response.json()).status!=='revoked')throw Error('DEVICE_UNAVAILABLE');
    clear();
  }
  if(typeof window.addEventListener==='function')window.addEventListener('storage',event=>{
    if(event.key===storageKey&&!event.newValue)suspend();
  });
  window.engine4AdminDevice={verifiedToken,read,revoke,suspend,clear,hasActivation:()=>!!activation()};
})();
