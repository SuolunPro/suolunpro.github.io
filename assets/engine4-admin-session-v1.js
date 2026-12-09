(() => {
  const authUrl='https://zssourkgabcxibggwhqm.supabase.co/auth/v1/';
  const apiKey='sb_publishable_94kSLoSqua2oF4T0C-qBmA_t3jlZ4h7';
  const key='ninety_engine4_admin_session_v1';
  const pendingKey='ninety_engine4_admin_pkce_v1';
  const adminEmail='877229723@qq.com';
  const callbackUrl='https://suolunpro.github.io/';
  let session=null,refresh=null,generation=0,verified=null,verification=null;
  const notify=state=>window.dispatchEvent(new CustomEvent('engine4-admin-session-change',{detail:{state}}));
  function save(value){
    session=value;
    try{
      if(value)sessionStorage.setItem(key,JSON.stringify(value));
      else sessionStorage.removeItem(key);
    }catch{}
  }
  function clear(){
    generation++;
    refresh=null;verified=null;verification=null;
    save(null);
    try{localStorage.removeItem(pendingKey)}catch{}
    notify('cleared');
    try{sessionStorage.removeItem('ninety_spf_admin_session')}catch{}
  }
  async function request(path,{body,token}={}){
    const headers={apikey:apiKey};
    if(body)headers['Content-Type']='application/json';
    if(token)headers.Authorization='Bearer '+token;
    return fetch(authUrl+path,{method:'POST',headers,body:body?JSON.stringify(body):undefined,
      cache:'no-store',signal:AbortSignal.timeout(10000)});
  }
  async function exchange(grant,body){
    const before=generation;
    const response=await request('token?grant_type='+grant,{body});
    if(!response.ok)throw Error(response.status<500&&response.status!==429?'ADMIN_AUTH_DENIED':'ADMIN_AUTH_UNAVAILABLE');
    const {access_token,refresh_token,expires_in}=await response.json();
    if(before!==generation||!access_token||!refresh_token||!(expires_in>0))throw Error('ADMIN_AUTH_UNAVAILABLE');
    save({access_token,refresh_token,expires_at:Date.now()+expires_in*1000});
    return access_token;
  }
  async function token(){
    if(refresh)return refresh;
    if(!session)throw Error('ADMIN_AUTH_DENIED');
    if(session.expires_at>Date.now()+30000)return session.access_token;
    refresh=exchange('refresh_token',{refresh_token:session.refresh_token});
    const pending=refresh;
    try{return await pending}
    finally{if(refresh===pending)refresh=null}
  }
  // Reuse the existing admin-only RPC with a non-existent fixture. The server
  // validates the current Auth user, session and live administrator membership
  // before returning not_available. No collection or additional login is needed.
  async function verifiedToken({fresh=false}={}){
    if(!session&&!restore())throw Error('ADMIN_AUTH_DENIED');
    const before=generation;
    let bearer;
    try{bearer=await token()}catch(error){if(before===generation)clear();throw error}
    if(before!==generation)throw Error('ADMIN_AUTH_DENIED');
    if(!fresh&&verified?.bearer===bearer&&verified.until>Date.now())return bearer;
    if(verification?.bearer===bearer&&verification.generation===before)return verification.promise;
    const pending={bearer,generation:before};
    pending.promise=(async()=>{
      try{
        const response=await fetch('https://zssourkgabcxibggwhqm.supabase.co/rest/v1/rpc/lazq_admin_fixture_v1',{
          method:'POST',headers:{apikey:apiKey,Authorization:'Bearer '+bearer,'Content-Type':'application/json'},
          body:JSON.stringify({p_source:'0'}),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',
          signal:AbortSignal.timeout(10000)});
        if(!response.ok)throw Error([401,403].includes(response.status)?'ADMIN_AUTH_DENIED':'ADMIN_AUTH_UNAVAILABLE');
        const result=await response.json();
        if(result?.status!=='not_available'||result.source_id!=='0'||result.used_in_model!==false||
           before!==generation||session?.access_token!==bearer)throw Error('ADMIN_AUTH_DENIED');
        verified={bearer,until:Math.min(Date.now()+30000,session.expires_at)};
        return bearer;
      }catch(error){
        if(before===generation){
          verified=null;
          if(error.message==='ADMIN_AUTH_DENIED')clear();
          else notify('unverified');
        }
        throw error;
      }finally{if(verification===pending)verification=null}
    })();
    verification=pending;
    return pending.promise;
  }
  function readPending(){
    try{
      const item=JSON.parse(localStorage.getItem(pendingKey)||'null');
      if(item?.email===adminEmail&&/^[A-Za-z0-9_-]{43}$/.test(item.verifier)&&Number.isFinite(item.created)&&Date.now()>=item.created&&Date.now()-item.created<600000)return item;
      localStorage.removeItem(pendingKey);
    }catch{}
    return null;
  }
  const base64url=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  let sendPending=null;
  async function sendLink(email){
    if(String(email).toLowerCase()!==adminEmail)throw Error('ADMIN_AUTH_DENIED');
    if(sendPending)return sendPending;
    if(readPending())return 'pending';
    const before=generation;
    sendPending=(async()=>{
      const verifier=base64url(crypto.getRandomValues(new Uint8Array(32)));
      const challenge=base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
      if(before!==generation)throw Error('ADMIN_AUTH_DENIED');
      const pending={email:adminEmail,verifier,created:Date.now()};
      localStorage.setItem(pendingKey,JSON.stringify(pending));
      try{
        const response=await request('otp?redirect_to='+encodeURIComponent(callbackUrl),{body:{
          email:adminEmail,create_user:false,code_challenge:challenge,code_challenge_method:'s256'}});
        if(!response.ok||before!==generation)throw Error('ADMIN_LINK_UNAVAILABLE');
        return 'sent';
      }catch(error){
        if(readPending()?.verifier===verifier)localStorage.removeItem(pendingKey);
        throw error;
      }
    })();
    try{return await sendPending}finally{sendPending=null}
  }
  // Capture and remove the one-time callback before any further page requests.
  // The code is useless without the browser-generated verifier.
  let callbackCode='';
  if(typeof location!=='undefined'&&location.origin===new URL(callbackUrl).origin){
    const url=new URL(location.href);
    if(url.searchParams.has('code')||url.searchParams.has('error')||url.searchParams.has('error_code')){
      if(readPending())callbackCode=url.searchParams.get('code')||'';
      for(const name of ['code','error','error_code','error_description'])url.searchParams.delete(name);
      history.replaceState(null,'',url.pathname+url.search+url.hash);
    }
  }
  async function completeLink(email){
    if(String(email).toLowerCase()!==adminEmail||!callbackCode)return false;
    const pending=readPending(),code=callbackCode;callbackCode='';
    if(!pending)throw Error('ADMIN_AUTH_DENIED');
    localStorage.removeItem(pendingKey);
    try{
      await exchange('pkce',{auth_code:code,code_verifier:pending.verifier});
      await verifiedToken({fresh:true});
      notify('verified');
      return true;
    }catch(error){clear();throw error}
  }
  function isVerified(){
    return !!session&&verified?.bearer===session.access_token&&verified.until>Date.now();
  }
  function restore(){
    try{
      const value=JSON.parse(sessionStorage.getItem(key)||'null');
      if(typeof value?.access_token==='string'&&typeof value.refresh_token==='string'&&Number.isFinite(value.expires_at)){
        session=value;
        return true;
      }
    }catch{}
    return false;
  }
  function signOut(){
    const accessToken=session?.access_token;
    clear();
    if(accessToken)request('logout?scope=local',{token:accessToken}).catch(()=>{});
  }
  async function ensureToken(email){
    if(String(email).toLowerCase()!==adminEmail)throw Error('ADMIN_AUTH_DENIED');
    return verifiedToken();
  }
  window.engine4AdminSession={signOut,restore,token,clear,ensureToken,verifiedToken,isVerified,sendLink,completeLink,linkPending:()=>!!readPending()};
})();
