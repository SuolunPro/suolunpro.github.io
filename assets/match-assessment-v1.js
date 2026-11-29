function startMatchAssessment(){
  const api='https://suolun-vip-staging.hjh19970220.workers.dev';
  const login=$('assessment-login'), panel=$('assessment-panel'), list=$('assessment-list');
  const notice=$('assessment-notice'), button=$('assessment-sign-in');
  let token='', inFlight=false, signature='', expiryTimer;
  $('vip-gate').hidden=true;
  $('assessment-app').hidden=false;

  async function request(path,body){
    const response=await fetch(api+path,{
      method:body?'POST':'GET',cache:'no-store',signal:AbortSignal.timeout(12000),
      headers:body?{'Content-Type':'application/json'}:{Authorization:'Bearer '+token},
      body:body?JSON.stringify(body):undefined
    });
    if(!response.ok)throw Object.assign(new Error('HTTP '+response.status),{status:response.status});
    return response.json();
  }

  function close(message){
    token='';signature='';clearTimeout(expiryTimer);
    list.replaceChildren();panel.hidden=true;login.hidden=false;notice.textContent=message;
  }

  function renderMatch(match){
    const root=el('div','assessment-body'), previous=active, prediction=match.prediction;
    try{
      for(const [key,name] of modules){
        active=key;
        const section=el('section','assessment-module');
        section.append(el('h3','',name));
        const data=prediction?.modules?.[key];
        if(key==='绿色场次'||key==='高赔挑战'){
          const chosen=key==='绿色场次'?visibleGreenPrediction(match):highOddsPicks(match).length;
          const hasMarket=key==='绿色场次'?prediction?.modules?.['胜平负']?.probabilities:
            [match.spf,match.rqspf].some(values=>values?.length===3&&values.every(value=>Number.isFinite(value)&&value>1));
          if(chosen)(key==='绿色场次'?greenCard:highOddsCard)(section,match);
          else section.append(el('p','',prediction?.status==='PREDICTED'&&hasMarket?'未入选':'数据缺失，无法评估'));
        }else if(key==='大小球研判'){
          if(ouPrediction(match))ouCard(section,match);
          else section.append(el('p','','数据缺失，无法评估'));
        }else if(key==='冷门预警'){
          if(match.manual_cold_warning||(data?.status==='TRIGGERED'&&data.triggered===true)){
            special(section,match);verdict(section,match);
            const evidence=Array.isArray(data?.evidence)?data.evidence.filter(item=>typeof item==='string'):[];
            for(const reason of evidence)section.append(el('p','',reason));
          }else if(data?.status==='WATCH'){
            section.append(el('p','','观察中 · 未触发正式预警'+(data.watch_direction?' · '+data.watch_direction:'')));
            for(const reason of data.watch||[])if(typeof reason==='string')section.append(el('p','',reason));
          }else section.append(el('p','',data?.status==='NOT_TRIGGERED'?'未触发':'数据缺失，无法评估'));
          if(data?.missing?.length)section.append(el('p','','未评估项：'+data.missing.join('、')));
        }else if(data?.status==='NOT_ON_SALE'||data?.top2?.length||data?.top3?.length||data?.top4?.length){
          renderStandardModule(section,match);
          if(typeof data.method==='string')section.append(el('p','v4-note',data.method));
        }else section.append(el('p','','数据缺失，无法评估'));
        root.append(section);
      }
    }finally{active=previous;}
    const analysis=el('section','assessment-module');
    analysis.append(el('h3','','综合分析'));
    if(!match.assessment?.length)analysis.append(el('p','','综合分析暂不可用'));
    for(const item of match.assessment||[]){
      const paragraph=el('p',item.title==='冷门风险优先'?'assessment-risk':'');
      paragraph.append(el('strong','',item.title+'　'),document.createTextNode(item.text));
      analysis.append(paragraph);
    }
    root.append(analysis);
    return root;
  }

  async function refresh(){
    if(!token||inFlight)return;
    inFlight=true;
    const session=token;
    try{
      const snapshot=await request('/admin/match-assessment');
      if(token!==session)return;
      const next=JSON.stringify(snapshot);
      if(next!==signature){
        const opened=new Set([...list.querySelectorAll('details[open]')].map(node=>node.dataset.match));
        const cards=document.createDocumentFragment();
        for(const match of matchesByNumber(snapshot.matches)){
          const card=el('details','card assessment-match');
          card.dataset.match=JSON.stringify([snapshot.sale_day,match.match_no,match.source_id]);
          const summary=el('summary','');
          fixture(summary,match);
          card.append(summary);
          const expand=()=>{if(card.open&&card.children.length===1)card.append(renderMatch(match));};
          card.open=opened.has(card.dataset.match);
          expand();
          card.addEventListener('toggle',expand);
          cards.append(card);
        }
        list.replaceChildren(cards);
        signature=next;
      }
      $('assessment-meta').textContent=snapshot.sale_day+' · '+snapshot.matches.length+' 场 · 快照 '+stamp(snapshot.generated_at)+'（北京时间）';
      login.hidden=true;panel.hidden=false;notice.textContent='';
    }catch(error){
      if(token!==session)return;
      if(error.status===401||error.status===403){close(error.status===403?'该账号没有管理员权限。':'登录已过期，请重新登录。');return;}
      notice.textContent='生产快照暂时无法读取，请重试。';
    }finally{inFlight=false;}
  }

  login.addEventListener('submit',async event=>{
    event.preventDefault();button.disabled=true;
    try{
      const session=await request('/auth/login',{email:$('assessment-email').value.trim(),password:$('assessment-password').value});
      if(!session.token||!Number.isFinite(session.expires_in))throw Error('invalid_session');
      token=session.token;
      clearTimeout(expiryTimer);
      expiryTimer=setTimeout(()=>close('登录已过期，请重新登录。'),session.expires_in*1000);
      await refresh();
    }catch(error){
      close(error.status===429?'尝试次数过多，请稍后再试。':error.status===401||error.status===403?'管理员登录失败，请核对账号和密码。':'登录服务暂不可用。');
    }finally{
      $('assessment-password').value='';button.disabled=false;
    }
  });
  $('assessment-logout').onclick=()=>close('已退出管理员登录。');
  $('assessment-refresh').onclick=refresh;
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
  setInterval(()=>{if(!document.hidden)refresh();},60000);
}
startMatchAssessment();
