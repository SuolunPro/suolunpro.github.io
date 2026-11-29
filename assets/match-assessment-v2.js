function startMatchAssessment(){
  const api='https://suolun-vip-staging.hjh19970220.workers.dev';
  const app=$('assessment-app'), panel=$('assessment-panel'), list=$('assessment-list');
  const notice=$('assessment-notice');
  if(!app.hidden)return;
  const member=vipMember;
  let inFlight=false, signature='';
  $('v4-app').hidden=true;
  app.hidden=false;panel.hidden=false;
  const current=()=>!app.hidden&&vipMember===member&&radarAdmin();

  function close(){
    app.hidden=true;list.replaceChildren();
    $('v4-app').hidden=!vipMember;
    if(location.hash==='#match-assessment')history.replaceState(null,'',location.pathname+location.search);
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
    if(!current()||inFlight)return;
    inFlight=true;
    try{
      const response=await fetch(api+'/admin/match-assessment',{
        cache:'no-store',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+vipCode}
      });
      if(!current())return;
      if(response.status===401||response.status===403){
        close();vipShowGate('会员资格已失效，请重新登录。');return;
      }
      if(!response.ok)throw Error('HTTP '+response.status);
      const snapshot=await response.json();
      if(!current())return;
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
      notice.textContent='';
    }catch(error){
      if(!current())return;
      notice.textContent='生产快照暂时无法读取，请重试。';
    }finally{inFlight=false;}
  }

  $('assessment-back').onclick=close;
  $('assessment-refresh').onclick=refresh;
  refresh();
}
setInterval(()=>{
  if(!document.hidden&&!$('assessment-app').hidden)$('assessment-refresh').click();
},60000);
