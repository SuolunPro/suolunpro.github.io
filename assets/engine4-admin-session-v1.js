(() => {
  const authUrl='https://zssourkgabcxibggwhqm.supabase.co/auth/v1/';
  const apiKey='sb_publishable_94kSLoSqua2oF4T0C-qBmA_t3jlZ4h7';
  const key='ninety_engine4_admin_session_v1';
  const pendingKey='ninety_engine4_admin_otp_sent_v1';
  const deviceKey='ninety_engine4_admin_device_v4';
  const maxTrust=90*86400000;
  const resendDelay=60000;
  const adminEmail='877229723@qq.com';
  let session=null,refresh=null,generation=0,verified=null,verification=null;
  const notify=state=>window.dispatchEvent(new CustomEvent('engine4-admin-session-change',{detail:{state}}));
  function save(value){
    session=value;
    try{
      if(value){
        sessionStorage.setItem(key,JSON.stringify(value));
        if(value.trusted_until>Date.now())localStorage.setItem(deviceKey,JSON.stringify(value));
      }else{sessionStorage.removeItem(key);localStorage.removeItem(deviceKey)}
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
    save({access_token,refresh_token,expires_at:Date.now()+expires_in*1000,trusted_until:session?.trusted_until||0});
    return access_token;
  }
  async function token(){
    if(refresh)return refresh;
    if(!session)throw Error('ADMIN_AUTH_DENIED');
    if(session.trusted_until&&session.trusted_until<=Date.now()){clear();throw Error('ADMIN_AUTH_DENIED')}
    if(session.expires_at>Date.now()+30000)return session.access_token;
    const before=generation;
    const renew=async()=>{
      if(before!==generation)throw Error('ADMIN_AUTH_DENIED');
      if(session?.trusted_until){
        const stored=readStoredDevice();
        if(!stored){clear();throw Error('ADMIN_AUTH_DENIED')}
        session=stored;
        if(session.expires_at>Date.now()+30000)return session.access_token;
      }
      return exchange('refresh_token',{refresh_token:session.refresh_token});
    };
    refresh=typeof navigator!=='undefined'&&navigator.locks?.request?navigator.locks.request(deviceKey,renew):renew();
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
      const sent=Number(localStorage.getItem(pendingKey));
      if(sent>0&&Date.now()>=sent&&Date.now()-sent<resendDelay)return sent;
    }catch{}
    return 0;
  }
  let sendPending=null,verifyPending=null;
  async function sendOtp(email){
    if(String(email).toLowerCase()!==adminEmail)throw Error('ADMIN_AUTH_DENIED');
    if(sendPending)return sendPending;
    if(readPending())return 'pending';
    const before=generation;
    sendPending=(async()=>{
      const response=await request('otp',{body:{email:adminEmail,create_user:false}});
      if(!response.ok||before!==generation)throw Error('ADMIN_OTP_UNAVAILABLE');
      try{localStorage.setItem(pendingKey,String(Date.now()))}catch{}
      return 'sent';
    })();
    try{return await sendPending}finally{sendPending=null}
  }
  async function verifyOtp(email,code){
    if(String(email).toLowerCase()!==adminEmail||!/^\d{6}$/.test(String(code)))throw Error('ADMIN_OTP_INVALID');
    if(verifyPending)return verifyPending;
    const before=generation;
    verifyPending=(async()=>{
      const response=await request('verify',{body:{email:adminEmail,token:String(code),type:'email'}});
      if(!response.ok)throw Error('ADMIN_OTP_INVALID');
      const {access_token,refresh_token,expires_in}=await response.json();
      if(before!==generation||!access_token||!refresh_token||!(expires_in>0))throw Error('ADMIN_AUTH_UNAVAILABLE');
      // Persist only after the server has confirmed this is the actual administrator.
      session={access_token,refresh_token,expires_at:Date.now()+expires_in*1000,trusted_until:0};
      try{
        await verifiedToken({fresh:true});
        if(before!==generation)throw Error('ADMIN_AUTH_DENIED');
        save({...session,trusted_until:Date.now()+maxTrust});
        localStorage.removeItem(pendingKey);
        notify('verified');
        return true;
      }catch(error){if(before===generation)clear();throw error}
    })();
    try{return await verifyPending}finally{verifyPending=null}
  }
  function readStoredDevice(){
    try{
      const value=JSON.parse(localStorage.getItem(deviceKey)||'null');
      if(typeof value?.access_token==='string'&&typeof value.refresh_token==='string'&&Number.isFinite(value.expires_at)&&Number.isFinite(value.trusted_until)&&value.trusted_until>Date.now()&&value.trusted_until<=Date.now()+maxTrust)return value;
      localStorage.removeItem(deviceKey);
    }catch{}
    return null;
  }
  function isVerified(){
    return !!session&&verified?.bearer===session.access_token&&verified.until>Date.now();
  }
  function restore(){
    const device=readStoredDevice();
    if(device){session=device;return true}
    try{
      const value=JSON.parse(sessionStorage.getItem(key)||'null');
      // A previously trusted but expired device cannot fall back to a tab session.
      if(value?.trusted_until){sessionStorage.removeItem(key);return false}
      if(typeof value?.access_token==='string'&&typeof value.refresh_token==='string'&&Number.isFinite(value.expires_at)){
        session=value;return true;
      }
    }catch{}
    return false;
  }
  function suspend(){
    generation++;refresh=null;verified=null;verification=null;session=null;
    try{sessionStorage.removeItem(key)}catch{}
    notify('cleared');
  }
  async function signOut(){
    if(!session)restore();
    let accessToken=session?.access_token;
    try{if(session)accessToken=await token()}catch{}
    clear();
    if(accessToken)await request('logout?scope=local',{token:accessToken}).catch(()=>{});
  }
  if(typeof window.addEventListener==='function')window.addEventListener('storage',event=>{
    if(event.key===deviceKey&&!event.newValue)suspend();
  });
  async function ensureToken(email){
    if(String(email).toLowerCase()!==adminEmail)throw Error('ADMIN_AUTH_DENIED');
    return verifiedToken();
  }
  window.engine4AdminSession={signOut,suspend,restore,token,clear,ensureToken,verifiedToken,isVerified,sendOtp,verifyOtp,otpPending:()=>!!readPending()};
})();
