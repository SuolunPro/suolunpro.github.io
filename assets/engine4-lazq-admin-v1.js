(() => {
  'use strict';
  const url='https://zssourkgabcxibggwhqm.supabase.co/rest/v1/rpc/lazq_admin_fixture_v1';
  const publicKey='sb_publishable_94kSLoSqua2oF4T0C-qBmA_t3jlZ4h7';
  const validSource=value=>/^[0-9]{1,18}$/.test(String(value??''));
  const kickoff=value=>String(value??'').replace('T',' ').slice(0,16);
  function sameFixture(data,match,day){
    const i=data?.identity;
    return data?.status==='ok'&&data.used_in_model===false&&i&&
      String(data.source_id)===String(match.source_id)&&String(i.source_id)===String(match.source_id)&&
      String(i.match_no)===String(match.match_no)&&i.sale_day===day&&
      i.home===match.home&&i.away===match.away&&i.league===match.league&&kickoff(i.kickoff)===kickoff(match.kickoff);
  }
  async function readFixture(source,token,fetcher=fetch){
    if(!validSource(source)||typeof token!=='string'||!token)throw Error('ADMIN_AUTH_DENIED');
    const response=await fetcher(url,{method:'POST',headers:{apikey:publicKey,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({p_source:String(source)}),cache:'no-store',signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw Error([401,403].includes(response.status)?'ADMIN_AUTH_DENIED':'LAZQ_UNAVAILABLE');
    const data=await response.json();
    if(!data||data.used_in_model!==false||String(data.source_id)!==String(source))throw Error('LAZQ_UNAVAILABLE');
    return data;
  }
  const names={strength:'综合实力评分（拉澳，非Elo）',recent:'近期战绩',standings:'积分及排名',h2h:'历史交锋',future:'未来赛程',injuries:'伤停信息',home:'主队',away:'客队',ratio:'评分',sections:'状态／进攻／防守',typeName:'类型',homeTotal:'主队',awayTotal:'客队',initial:'初始',current:'即时',handicap:'让球数',name:'名称',paiMing:'排名',jiFen:'积分'};
  const omit=new Set(['raw','identity','elo','logo_url','source_url','gameId','homeTeamId','awayTeamId','homeSid','awaySid','source','method','quality','used_in_model','official_direct']);
  function element(tag,text){const n=document.createElement(tag);if(text!=null)n.textContent=String(text);return n}
  function showValue(parent,value,depth=0){
    if(value==null||depth>5)return;
    if(typeof value!=='object'){parent.append(element('span',String(value).slice(0,1000)));return}
    if(Array.isArray(value)){for(const item of value.slice(0,30)){const row=element('div');showValue(row,item,depth+1);parent.append(row)}return}
    for(const [key,item] of Object.entries(value).slice(0,40)){
      if(omit.has(key)||item==null)continue;
      const row=element('div');row.append(element('strong',(names[key]||key)+'：'));showValue(row,item,depth+1);parent.append(row);
    }
  }
  function mount(card,match,day,context){
    if(!context.allowed()||!validSource(match.source_id))return;
    const root=element('details');root.className='intel-review';root.style.marginTop='10px';
    root.append(element('summary','拉澳赛前情报与基本面 · 管理员影子'));
    const body=element('div');root.append(body);card.append(root);
    let seq=0;
    const current=id=>id===seq&&root.isConnected&&root.open&&context.allowed();
    function login(id){
      if(!current(id))return;
      const form=element('form'),password=element('input'),button=element('button','管理员验证');
      password.type='password';password.autocomplete='current-password';password.required=true;password.placeholder='管理员登录密码';button.type='submit';
      form.append(element('p','此处需通过独立管理员身份验证。'),password,button);
      body.replaceChildren(form);
      form.onsubmit=async event=>{
        event.preventDefault();if(!current(id))return;
        button.disabled=true;const value=password.value;password.value='';
        try{await window.engine4AdminSession.signIn(context.email,value);if(current(id))await load(id)}
        catch{if(current(id))body.replaceChildren(element('p','管理员验证失败。关闭后重新打开可重试。'))}
      };
    }
    async function load(id){
      if(!current(id))return;
      body.replaceChildren(element('p','正在读取影子资料…'));
      try{
        const session=window.engine4AdminSession;
        if(!session)throw Error('LAZQ_UNAVAILABLE');
        let token;
        try{token=await session.token()}catch{if(!session.restore())return login(id);token=await session.token()}
        if(!current(id))return;
        const data=await readFixture(match.source_id,token);
        if(!current(id))return;
        body.replaceChildren();
        if(data.status==='not_available'){body.append(element('p','暂无数据'));return}
        if(!sameFixture(data,match,day))throw Error('LAZQ_UNAVAILABLE');
        body.append(element('p','影子数据 · 未参与正式预测 · 第三方资料未独立核实'));
        let count=0;
        for(const intel of (Array.isArray(data.intel)?data.intel:[]).slice(0,30)){
          if(intel.used_in_model!==false)continue;
          const item=element('div');item.append(element('strong',intel.headline||'赛前情报'));showValue(item,intel.highlights);body.append(item);count++;
        }
        if(data.basic?.used_in_model===false&&data.basic.data){
          const section=element('div');showValue(section,data.basic.data);if(section.childNodes.length){body.append(section);count++}
        }
        for(const market of (Array.isArray(data.market)?data.market:[])){
          if(market.used_in_model!==false||!['william_1x2','jc_spf','jc_rqspf'].includes(market.field))continue;
          const item=element('div');item.append(element('strong',market.field==='william_1x2'?'威廉希尔备用欧赔':market.field==='jc_spf'?'普通SP（拉澳转录，非体彩直采）':'让球SP（拉澳转录，非体彩直采）'));
          showValue(item,market.data);body.append(item);count++;
        }
        if(!count)body.append(element('p','暂无数据'));
      }catch(error){
        if(!current(id))return;
        if(error.message==='ADMIN_AUTH_DENIED'){window.engine4AdminSession?.clear();login(id)}
        else body.replaceChildren(element('p','影子资料暂时无法读取，正式预测不受影响。'));
      }
    }
    root.addEventListener('toggle',()=>{const id=++seq;body.replaceChildren();if(root.open)load(id)});
  }
  if(typeof module!=='undefined'&&module.exports)module.exports={sameFixture,readFixture,validSource};
  else window.engine4LazqAdmin={mount};
})();
