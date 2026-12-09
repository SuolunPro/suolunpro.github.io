(() => {
  const authUrl='https://zssourkgabcxibggwhqm.supabase.co/auth/v1/';
  const apiKey='sb_publishable_94kSLoSqua2oF4T0C-qBmA_t3jlZ4h7';
  const key='ninety_engine4_admin_session_v1';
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
  async function signIn(email,password){
    clear();
    try{
      await exchange('password',{email,password});
      await verifiedToken({fresh:true});
      notify('verified');
    }catch(error){clear();throw error}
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
  let loginPending=null;
  async function ensureToken(email){
    if(session||restore()){
      try{return await verifiedToken()}catch{clear()}
    }
    if(loginPending)return loginPending;
    if(typeof email!=='string'||!email)throw Error('ADMIN_AUTH_DENIED');
    const dialog=document.createElement('dialog');
    const form=document.createElement('form');
    const label=document.createElement('label');
    label.textContent='管理员身份验证';
    const password=document.createElement('input');
    password.type='password';password.autocomplete='current-password';password.required=true;
    password.placeholder='管理员登录密码';
    const submit=document.createElement('button');submit.type='submit';submit.textContent='验证';
    const cancel=document.createElement('button');cancel.type='button';cancel.textContent='取消';
    const message=document.createElement('p');message.setAttribute('role','status');
    label.append(password);form.append(label,submit,cancel,message);dialog.append(form);
    document.body.append(dialog);
    loginPending=new Promise((resolve,reject)=>{
      let done=false;
      const finish=(error,value)=>{if(done)return;done=true;password.value='';dialog.close();dialog.remove();error?reject(error):resolve(value)};
      cancel.onclick=()=>finish(Error('ADMIN_AUTH_DENIED'));
      dialog.addEventListener('cancel',event=>{event.preventDefault();finish(Error('ADMIN_AUTH_DENIED'))});
      form.onsubmit=async event=>{
        event.preventDefault();submit.disabled=true;cancel.disabled=true;
        const value=password.value;password.value='';
        try{await signIn(email,value);finish(null,await token())}
        catch{message.textContent='管理员验证失败。请重试。';submit.disabled=false;cancel.disabled=false}
      };
      dialog.showModal();
    });
    try{return await loginPending}finally{loginPending=null}
  }
  window.engine4AdminSession={signIn,signOut,restore,token,clear,ensureToken,verifiedToken};
})();
