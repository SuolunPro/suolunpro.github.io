(() => {
  const authUrl='https://zssourkgabcxibggwhqm.supabase.co/auth/v1/';
  const apiKey='sb_publishable_94kSLoSqua2oF4T0C-qBmA_t3jlZ4h7';
  const key='ninety_engine4_admin_session_v1';
  let session=null,refresh=null,generation=0;
  function save(value){
    session=value;
    try{
      if(value)sessionStorage.setItem(key,JSON.stringify(value));
      else sessionStorage.removeItem(key);
    }catch{}
  }
  function clear(){
    generation++;
    refresh=null;
    save(null);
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
  async function signIn(email,password){
    clear();
    await exchange('password',{email,password});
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
      try{return await token()}catch{clear()}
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
  window.engine4AdminSession={signIn,signOut,restore,token,clear,ensureToken};
})();
