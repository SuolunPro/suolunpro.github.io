/* No credentials or intelligence bundled. */
const createIntel=function createIntel(){
 const sides={home:'主队情报',away:'客队情报',neutral:'中立情报'},cats={injury:'伤停与阵容',form:'近期状态',motivation:'战意与赛程',venue:'主客场优势',h2h:'历史交锋',other:'其他关键情报'},charts={strength:'综合实力',recent_form:'近期状态',attack:'进攻能力',defense:'防守能力'},tables={recent:'近期战绩',standings:'积分排名',injuries:'伤停名单',h2h:'历史交锋',future:'未来赛程',odds:'赔率变化'};
 const iso=v=>typeof v==='string'&&Number.isFinite(Date.parse(v)),str=v=>typeof v==='string'&&!!v.trim(),dayOk=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||''),kick=v=>String(v??'').replace('T',' ').slice(0,16);
 const endpointOk=v=>typeof v==='string'&&/^https:\/\/zssourkgabcxibggwhqm\.supabase\.co\/functions\/v1\/[a-z0-9-]+$/.test(v);
 // Only explicit, verified aliases for the same competition are interchangeable.
 const leagueKey=v=>v==='欧罗巴'||v==='欧罗巴杯'?'欧罗巴杯':v==='澳洲甲'?'澳超':v;

 const factorNames=['交锋','状态','主客','阵容','指数','人气'];
 // Accept only the server's display contract. No factor scoring or weights run in the browser.
 function normalizeFactors(value){
  if(!Array.isArray(value))return [];
  return factorNames.flatMap(name=>{
   const found=value.filter(x=>x?.name===name);if(found.length!==1)return [];
   const x=found[0];if(!['distribution','qualitative','unavailable'].includes(x.kind)||!str(x.note)||x.note.length>500)return [];
   if(x.kind==='distribution'){
    if(!str(x.label)||x.label.length>100||!Array.isArray(x.values)||x.values.length!==3||!x.values.every(v=>Number.isInteger(v)&&v>=0&&v<=100)||x.values.reduce((a,b)=>a+b,0)!==100)return [];
    return [{name,kind:x.kind,label:x.label,values:[...x.values],note:x.note}];
   }
   return [{name,kind:x.kind,note:x.note}];
  });
 }
 function renderSixFactors(parent,r){
  const data=normalizeFactors(r.sixFactors).filter(x=>x.kind!=='unavailable');
  if(!data.length)return null;
  const sec=section(parent,data.length===factorNames.length?'六要素分析':'赛前要素分析');
  if(data.some(x=>x.kind==='distribution')){
   const legend=n('div','intel-six-legend');
   for(const [i,t] of ['主队方向','平局方向','客队方向'].entries())legend.append(n('span','intel-six-c'+i,t));
   sec.append(legend,n('p','vip-intel-meta','各项比例仅供参考，不代表赛果概率。'));
  }
  for(const x of data){
   const item=n('div','intel-six-row'),title=n('div','intel-six-title');
   title.append(n('strong','',x.name));
   if(x.kind==='distribution')title.append(n('small','vip-intel-meta',x.label));
   item.append(title);
   if(x.kind==='distribution'){
    const bar=n('div','intel-six-bar'),labels=n('div','intel-six-values');
    x.values.forEach((v,i)=>{const part=n('span','intel-six-c'+i);part.style.width=v+'%';bar.append(part);labels.append(n('span','intel-six-c'+i,v+'%'))});
    item.append(bar,labels);
   }
   item.append(n('p','intel-six-note',x.note));sec.append(item);
  }
  return sec;
 }

 function normalize(d,matches,day){
  if(!dayOk(day)||d?.sale_day!==day||d.ok!==true||d.used_in_model!==false||!Array.isArray(d.matches)||d.match_count!==d.matches.length)throw Error('INVALID_INTEL');
  const ids=d.matches.map(f=>String(f?.match_id));
  if(new Set(ids).size!==ids.length||d.matches.some(f=>!f||!Array.isArray(f.items)||!Number.isInteger(f.count)||f.count!==f.items.length)||d.count!==d.matches.reduce((sum,f)=>sum+f.count,0))throw Error('INVALID_INTEL');
  const map=new Map(matches.map(m=>[String(m.source_id),m])),seen=new Set(),rows=[];
  for(const f of d.matches){
   const id=String(f.match_id),m=map.get(id);
   // Never attach a mismatched record to a different fixture. Isolate it instead.
   if(!m||f.sale_day!==day||String(f.match_no)!==String(m.match_no)||f.home_team!==m.home||f.away_team!==m.away||!str(f.league)||!str(m.league)||leagueKey(f.league)!==leagueKey(m.league)||Date.parse(f.kickoff_at)!==Date.parse(kick(m.kickoff).replace(' ','T')+':00+08:00')||f.used_in_model!==false||!iso(f.captured_at))continue;
   if(f.items.some(x=>!x||!['home','away','unknown'].includes(x.side)||!str(x.category)||!str(x.title)||!str(x.body)||!iso(x.captured_at)))continue;
   seen.add(id);
   const intel=f.items.map(x=>({side:x.side==='unknown'?'neutral':x.side,category:x.category,title:x.title,body:x.body,captured_at:x.captured_at,source:'拉澳'}));
   rows.push({match:m,count:f.count,captured_at:f.captured_at,intel,structured:f.structured,sixFactors:normalizeFactors(f.six_factors)});
  }
  // Preserve the existing fail-closed and same-day last-valid-display behavior when no record is trustworthy.
  if(d.matches.length&&!rows.length)throw Error('INVALID_INTEL');
  return [...rows,...matches.filter(m=>!seen.has(String(m.source_id))).filter((m,i,a)=>a.findIndex(v=>String(v.source_id)===String(m.source_id))===i).map(match=>({match,count:0,intel:[],structured:undefined,captured_at:null}))].sort((a,b)=>String(a.match.match_no).localeCompare(String(b.match.match_no), 'zh', {numeric:true}));
 }
 async function read(day,signal,fetcher=fetch){
  if(!dayOk(day)||signal?.aborted)throw Error('INVALID_INTEL');
  const endpoint='https://zssourkgabcxibggwhqm.supabase.co/functions/v1/ninety-engine4-vip-intel-v1';
  const response=await fetcher(endpoint+'?sale_day='+encodeURIComponent(day),{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal});
  if(response.status===403)throw Error('MODULE_DISABLED');
  if(response.status===429)throw Error('RATE_LIMITED');
  if(!response.ok)throw Error('INTEL_UNAVAILABLE');
  const d=await response.json();
  if(signal?.aborted||d?.ok!==true)throw Error('INVALID_INTEL');
  return d;
 }
 // One authorized, in-memory daily response shared by all three views.
 function createReadCache(fetchData=read,clock=()=>Date.now(),ttl=300000){
  let entry=null;
  function clear(){entry?.controller?.abort();entry=null}
  function scope(member,day){
   if(!member||!dayOk(day))throw Error('INVALID_INTEL_SCOPE');
   if(entry?.member!==member||entry?.day!==day){clear();entry={member,day,at:-Infinity,data:null,pending:null,error:null,controller:null}}
   return entry;
  }
  function peek(member,day){
   return entry?.member===member&&entry?.day===day&&clock()-entry.at<ttl?entry.data:null;
  }
  function get(member,day,force=false){
   const e=scope(member,day);
   if(e.pending)return e.pending;
   if(!force&&clock()-e.at<ttl)return e.error?Promise.reject(e.error):Promise.resolve(e.data);
   e.at=clock();e.controller=new AbortController();
   e.pending=Promise.resolve().then(()=>fetchData(day,AbortSignal.any([e.controller.signal,AbortSignal.timeout(15000)]))).then(data=>{
    if(entry!==e)throw Error('STALE_INTEL_SCOPE');
    e.data=data;e.error=null;return data;
   }).catch(error=>{if(entry===e){e.error=error;e.data=null}throw error}).finally(()=>{e.pending=null;e.controller=null});
   return e.pending;
  }
  return {get,peek,clear};
 }
 // Directional display only. A title is evidence, not an independent prediction.
 function linkedDirection(match,mode){
  if(mode==='胜平负'){
   const d=match.prediction?.modules?.['胜平负'];
   return ['胜','平','负'].includes(d?.top1)?d.top1:null;
  }
  if(mode==='冷门预警'){
   const w=match.prediction?.modules?.['冷门预警'];
   if(w?.status==='TRIGGERED'&&w.triggered===true&&['主队不胜','主队不败','分胜负'].includes(w.direction))return w.direction;
   const m=match.manual_cold_warning;
   return m?.status==='MANUAL_REVIEW_WARNING'&&['主队不胜','主队不败','分胜负'].includes(m.direction)?m.direction:null;
  }
  return null;
 }
 function directionalTone(x){
  const t=x.title;
  if(!str(t)||!/^(home|away)$/.test(x.side))return null;
  if((x.side==='home'&&/^客队/.test(t))||(x.side==='away'&&/^主队/.test(t)))return null;
  if(/存疑|或许|可能|预计|有望|有待|尚未|不确定|未定|能否|是否|[?？]|但是|不过|然而|但|而另|尽管|虽然|此前|上赛季|去年|历史交锋|对手|客队|主队/.test(t.replace(/^(主队|客队)[：:，, ]?/, '')))return null;
  // Narrow factual signals. Ambiguous terms such as '优势' and generic injury mentions do not qualify.
  const bad=/缺席|缺阵|伤缺|确认伤停|确定伤停|因伤.{0,8}(无缘|休战)|停赛|连败|连续.{0,8}不胜|未尝胜|防守.{0,5}(低迷|薄弱|不稳)|进攻.{0,5}(低迷|乏力)|[一二三四五六七八九十\d]+场.{0,5}不胜/.test(t);
  const good=/连胜|连续.{0,8}不败|保持不败|阵容(?:保持)?完整|确认复出|正式复出|伤愈复出|状态(?:持续)?回升|[一二三四五六七八九十\d]+场.{0,5}不败/.test(t);
  if(bad===good||/未缺席|没有缺席|不缺阵|未缺阵|未停赛|没有伤停|无伤停|未复出|无法复出|无缘复出|没有连败|终结.{0,8}(连败|不胜|连胜|不败)|结束.{0,8}(连败|不胜|连胜|不败)|打破.{0,8}(连败|不胜|连胜|不败)|避免.{0,8}(连败|不胜)|不再|并非/.test(t))return null;
  return bad?'bad':'good';
 }
 function linkedHighlights(items,direction){
  const favored=['胜','主队不败'].includes(direction)?'home':['负','主队不胜'].includes(direction)?'away':null;
  const support=[],risk=[],seen=new Set();
  if(!favored&&!['平','分胜负'].includes(direction))return {support,risk};
  const ordered=[...items].sort((a,b)=>Number(/伤停|阵容|injury/.test(b.category))-Number(/伤停|阵容|injury/.test(a.category)));
  for(const x of ordered){
   if(!x||!str(x.title)||!['home','away','neutral'].includes(x.side))continue;
   const key=x.side+'|'+x.title.trim();if(seen.has(key))continue;seen.add(key);
   let target=null;
   if(favored){
    const kind=directionalTone(x);if(!kind)continue;
    target=(x.side===favored)===(kind==='good')?support:risk;
   }else{
    // Team strength or injuries alone cannot validate a draw or a decisive outcome.
    const t=x.title;
    if(/存疑|可能|或许|预计|有望|[?？]|但|不过|终结|结束|上赛季|历史交锋|避免|不再/.test(t))continue;
    const draws=!/无平局|没有平局|不出现平局/.test(t)&&/连续.{0,8}(战平|打平|平局)|[一二三四五六七八九十\d]+连平/.test(t);
    const decisive=/连续.{0,8}(分出胜负|无平局)|[一二三四五六七八九十\d]+场(?:均|全部)分出胜负/.test(t);
    if(draws===decisive)continue;
    target=(direction==='平')===draws?support:risk;
   }
   target.push({side:x.side,label:x.side==='home'?'主队':x.side==='away'?'客队':'中立',title:x.title});
  }
  return {support:support.slice(0,risk.length?2:3),risk:risk.slice(0,1)};
 }
 const n=(tag,cls,txt)=>{const x=document.createElement(tag);if(cls)x.className=cls;if(txt!=null)x.textContent=String(txt);return x};

 function tone(x){
  if(x.side==='neutral')return 'neutral';
  const t=x.title;
  const bad=/缺席|缺阵|伤停|受伤|伤势|停赛|空场|重罚|实力受损|未尝胜|不胜|连败|低迷|薄弱|隐患|无心|休战|末席/.test(t);
  const good=/连胜|回归|复出|状态回升|状态持续回升|阵容完整|阵容保持完整|优势|压力相对较小/.test(t);
  if(bad===good||/存疑|或许|疑似|未定|不确定|但|而另/.test(t))return 'neutral';
  return bad?'bad':'good';
 }
 function highlights(items){
  const priority=x=>/伤停|阵容|重要|战意|injury|motivation/.test(x.category)?0:1;
  const sorted=[...items].sort((a,b)=>priority(a)-priority(b));
  const seen=new Set(),groups=new Set(),out=[];
  const add=x=>{const key=x.side+'|'+x.title.trim();if(seen.has(key))return;seen.add(key);groups.add(x.side+'|'+tone(x));out.push(x)};
  for(const x of sorted)if(out.length<5&&!groups.has(x.side+'|'+tone(x)))add(x);
  for(const x of sorted)if(out.length<5)add(x);
  return out;
 }
 const scalar=x=>typeof x==='string'||(typeof x==='number'&&Number.isFinite(x));
 function validTable(v){return Array.isArray(v?.columns)&&v.columns.length>0&&v.columns.every(str)&&Array.isArray(v.rows)&&v.rows.length>0&&v.rows.every(row=>Array.isArray(row)&&row.length===v.columns.length&&row.every(scalar));}
 const ix=(v,k)=>v.columns.indexOf(k);
 const dateOf=(v,row)=>String(row[ix(v,'日期')>=0?ix(v,'日期'):ix(v,'时间')]??'');
 const newest=(v,rows)=>[...rows].sort((a,b)=>dateOf(v,b).localeCompare(dateOf(v,a)));
 function recentGroups(v,m){
  if(!validTable(v)||!['球队','日期','主队','客队','比分'].every(k=>ix(v,k)>=0))return [];
  return [['主队',m.home],['客队',m.away]].map(([side,name])=>{
   const all=newest(v,v.rows.filter(r=>r[ix(v,'球队')]===side&&dateOf(v,r).slice(0,10)<kick(m.kickoff).slice(0,10)));
   const h=ix(v,'主队'),a=ix(v,'客队'),s=ix(v,'比分');
   // Exact official name, otherwise a unique common team across the trusted side's records.
   const common=all.length>=3?[...new Set([all[0][h],all[0][a]])].filter(t=>all.every(r=>r[h]===t||r[a]===t)):[];
   const team=all.every(r=>r[h]===name||r[a]===name)?name:common.length===1?common[0]:name;
   const rows=all.map(r=>{const score=String(r[s]).match(/^(\d+)\s*[:：-]\s*(\d+)$/);let result='';if(score&&((r[h]===team)!==(r[a]===team))){const diff=(Number(score[1])-Number(score[2]))*(r[h]===team?1:-1);result=diff>0?'胜':diff<0?'负':'平'}return {row:r,result,opponent:r[h]===team?r[a]:r[a]===team?r[h]:r[h]+' / '+r[a],score:r[s],date:dateOf(v,r)}});
   return {side,name,rows};
  });
 }
 function section(parent,label){const sec=n('section','vip-intel-section');sec.append(n('h3','',label));parent.append(sec);return sec}
 function fold(parent,label,key,build,lazy){const d=n('details','vip-intel-fold');d.dataset&&(d.dataset.intelFold=key);d.append(n('summary','',label));const content=n('div','vip-intel-fold-body');d.append(content);parent.append(d);lazyMount(d,()=>build(content),lazy);return content}
 function table(parent,v,rows=v.rows,columns=v.columns){
  if(!rows.length)return;
  const wrap=n('div','vip-intel-scroll'),t=n('table','vip-intel-table'),head=n('thead'),tr=n('tr'),body=n('tbody');
  columns.forEach(c=>tr.append(n('th','',c)));head.append(tr);t.append(head);
  rows.forEach(row=>{const line=n('tr');row.forEach(c=>line.append(n('td','',c)));body.append(line)});t.append(body);wrap.append(t);parent.append(wrap);
 }
 function textItems(parent,list){for(const cat of new Set(list.map(x=>x.category))){parent.append(n('h4','',Object.hasOwn(cats,cat)?cats[cat]:cat));for(const x of list.filter(x=>x.category===cat)){const item=n('article','vip-intel-item');item.append(n('strong','',x.title),n('p','vip-intel-copy',x.body));parent.append(item)}}}
 function importantPlayer(r,v,row){
  const p=String(row[ix(v,'球员')]??''),side=row[ix(v,'球队')]==='主队'?'home':row[ix(v,'球队')]==='客队'?'away':'';
  if(!p||!side)return '';
  const role=ix(v,'角色');if(role>=0&&/核心|主力|队长/.test(String(row[role])))return String(row[role]);
  for(const x of r.intel.filter(x=>x.side===side)){
   for(const sentence of (x.title+'。'+x.body).split(/[。！？\n]/)){
    const i=sentence.indexOf(p);if(i<0)continue;
    const before=sentence.slice(Math.max(0,i-12),i);
    const m=before.match(/(核心|主力|队长|首席前锋)(?:球员|前锋|后卫|中场|门将)?[、：:（(\s]*$/);
    if(m)return m[1];
   }
  }
  return '';
 }
 function futureRows(v,m){
  const time=ix(v,'时间'),side=ix(v,'球队');if(time<0||side<0)return v.rows;
  const toMs=s=>/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)?Date.parse(s.replace(' ','T')+':00+08:00'):NaN;
  const base=toMs(kick(m.kickoff));const rows=[];
  for(const label of ['主队','客队']){
   let prev=base;
   for(const row of v.rows.filter(r=>r[side]===label).sort((a,b)=>String(a[time]).localeCompare(String(b[time])))){
    const ms=toMs(String(row[time]));if(Number.isFinite(ms)&&ms<=base)continue;
    const gap=Number.isFinite(prev)&&Number.isFinite(ms)&&ms>prev?((ms-prev)/3600000).toFixed(1)+'小时':'—';
    rows.push([...row,gap]);prev=ms;
   }
  }return rows;
 }

 // Read-only presentation of the existing published snapshot; never re-run a prediction here.
 function publishedModelSummary(match,access={}){
  const out=[],p=match.prediction,mods=p?.modules||{};
  const probability=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1?(x*100).toFixed(1)+'%':null;
  const names={'胜':'主胜','平':'平局','负':'客胜','让胜':'让胜','让平':'让平','让负':'让负'};
  const retained=k=>{const v=match.module_retention?.[k];return !!v&&!match.settlement&&(v.status==='EXPIRED'||Date.now()>=Date.parse(v.expires_at))};
  const add=(name,value,detail='')=>out.push({name,value,detail});
  if(p?.status==='PREDICTED'){
   for(const [key,name,allowed] of [['胜平负','胜平负',['胜','平','负']],['让球','让球胜平负',['让胜','让平','让负']]]){
    const m=mods[key];if(!m)continue;
    const picks=Array.isArray(m.top2)?m.top2.filter(x=>allowed.includes(x)):[];
    const probs=allowed.map(x=>[names[x],probability(m.probabilities?.[x])]).filter(x=>x[1]);
    if(!picks.length&&!probs.length)continue;
    const handicap=key==='让球'&&Number.isFinite(m.handicap)?'主队 '+(m.handicap>0?'+':'')+m.handicap+'球 · ':'';
    add(name,handicap+(picks.length?picks.map(x=>names[x]).join(' / '):'概率参考'),[...probs.map(x=>x.join(' ')),retained(key)?'待更新':''].filter(Boolean).join(' · '));
   }
   if(access.marginAllowed===true){
    const picks=Array.isArray(access.marginPicks)?access.marginPicks.filter(x=>['主队最多输 1 球','客队最多输 1 球'].includes(x?.label)):[];
    if(picks.length)add('分差研判',picks.map(x=>x.label).join(' / '),retained('比分')?'待更新':'');
   }
   const half=mods['半全场'],hp=Array.isArray(half?.top2)?half.top2:half?.top3;
   const ht=Array.isArray(hp)?hp.filter(x=>typeof x==='string'&&/^[胜平负]-[胜平负]$/.test(x)):[];
   if(ht.length)add('半全场',ht.join(' / '),retained('半全场')?'待更新':'');
  }
  const cold=match.manual_cold_warning?.direction||mods['冷门预警']?.direction;
  if(access.coldPublished===true&&['主队不胜','主队不败','分胜负'].includes(cold))add('冷门预警',cold,match.manual_cold_warning?'人工预警':'正式预警');
  return out;
 }
 function lazyMount(detail,build,lazy){
  let mounted=false;
  detail._mountIntel=()=>{if(mounted)return;mounted=true;build()};
  if(!lazy)detail._mountIntel();
  else detail.addEventListener('toggle',()=>{if(detail.open)detail._mountIntel()});
 }
 function render(root,rows,fixture,{lazy=false}={}){
  const frag=document.createDocumentFragment();
  for(const r of rows){
   const card=n('article','card vip-intel-card'),detail=n('details','vip-intel-details'),summary=n('summary','vip-intel-summary'),body=n('div','vip-intel-body');
   fixture(summary,r.match);summary.append(n('small','vip-intel-meta',r.count?r.count+'条情报':'暂无文字情报'),n('small','vip-intel-meta',' · '+(r.structured?'基本面已收录':'基本面待补充')));
   lazyMount(detail,()=>{
   if(Array.isArray(r.modelSummary)&&r.modelSummary.length){
    const model=section(body,'九十刻度模型研判'),grid=n('div','vip-intel-model-grid');
    for(const item of r.modelSummary){const block=n('div','vip-intel-model-row');block.append(n('span','vip-intel-meta',item.name),n('strong','',item.value));if(item.detail)block.append(n('small','vip-intel-meta',item.detail));grid.append(block)}
    model.append(grid);model.append(n('small','vip-intel-meta','同步原模块已发布研判，仅供参考。'));
   }
   const quick=section(body,'核心情报速览');
   const picks=highlights(r.intel);
   if(!picks.length)quick.append(n('p','vip-intel-meta','暂无文字情报，以下仅展示已采集的基本面。'));
   for(const x of picks){const kind=tone(x),label=(x.side==='home'?'主队':x.side==='away'?'客队':'中立')+(kind==='good'?'利好':kind==='bad'?'隐患':'情报');const line=n('div','vip-intel-highlight '+kind);line.append(n('strong','vip-intel-tag',label),n('span','',x.title));quick.append(line)}
   const base=section(body,'可视化基本面');
   let available=false;
   const comparisons=r.structured?.comparisons;
   const chart=n('div','vip-intel-charts');
   for(const [k,label] of Object.entries(charts)){
    const v=comparisons?.[k];if(!v||![v.home,v.away,v.scale_max].every(Number.isFinite)||Math.min(v.home,v.away)<0||v.scale_max<=0||Math.max(v.home,v.away)>v.scale_max)continue;
    const sec=n('div','vip-intel-metric');sec.append(n('h4','',label));
    for(const [side,value,cls] of [['主队',v.home,'home'],['客队',v.away,'away']]){const row=n('div','vip-intel-bar-row'),track=n('span','vip-intel-track'),bar=n('span','vip-intel-bar '+cls);bar.style.width=(100*value/v.scale_max)+'%';track.append(bar);row.append(n('span','',side),track,n('strong','',value));sec.append(row)}chart.append(sec);available=true;
   }
   if(chart.children.length){base.append(chart,n('small','vip-intel-meta','基本面对比指标，非胜平负概率或Elo评分。'))}
   const data=r.structured?.tables||{},recent=data.recent,groups=recentGroups(recent,r.match);
   if(groups.some(g=>g.rows.length)){
    available=true;const sec=section(base,'近期战绩 · 各近5场');
    for(const g of groups){if(!g.rows.length)continue;sec.append(n('h4','',g.name));const strip=n('div','vip-intel-form');for(const x of g.rows.slice(0,5)){const c=n('div','vip-intel-form-cell'),tag=n('strong','vip-intel-result '+(x.result==='胜'?'good':x.result==='负'?'bad':'neutral'),x.result||'—');c.append(tag,n('small','',x.date.slice(5)),n('b','',x.score),n('span','',x.opponent));strip.append(c)}sec.append(strip)}
   }
   const injuries=data.injuries;
   if(validTable(injuries)){available=true;const sec=section(base,'伤停名单');for(const side of ['主队','客队']){const list=injuries.rows.filter(row=>row[ix(injuries,'球队')]===side);if(!list.length)continue;sec.append(n('h4','',side));const sorted=[...list].sort((a,b)=>Number(!!importantPlayer(r,injuries,b))-Number(!!importantPlayer(r,injuries,a)));for(const row of sorted.slice(0,5)){const item=n('div','vip-intel-injury'),role=importantPlayer(r,injuries,row);item.append(n('strong','',row[ix(injuries,'球员')]),n('span','',row[ix(injuries,'位置')]),n('span','',row[ix(injuries,'原因')]));if(role)item.append(n('b','vip-intel-result bad',role));sec.append(item)}}}
   const standings=data.standings;
   if(validTable(standings)){available=true;const sec=section(base,'积分排名');const rows=standings.rows.filter(row=>row[ix(standings,'类型')]==='总');const keys=['球队','排名','胜','平','负','积分'];if(keys.every(k=>ix(standings,k)>=0)&&rows.length)table(sec,standings,rows.map(row=>keys.map(k=>row[ix(standings,k)])),keys);else table(sec,standings,standings.rows.slice(0,2));}
   const h2h=data.h2h;
   if(validTable(h2h)){available=true;table(section(base,'历史交锋 · 近5场'),h2h,newest(h2h,h2h.rows).slice(0,5))}
   const future=data.future;
   if(validTable(future)){available=true;const sec=section(base,'未来赛程');const augmented=futureRows(future,r.match);if(ix(future,'时间')>=0&&ix(future,'球队')>=0){table(sec,future,augmented,[...future.columns,'开球间隔']);sec.append(n('small','vip-intel-meta','开球时间之间的间隔，非实际休息时长。'))}else table(sec,future)}
   if(!available)base.append(n('p','vip-intel-meta','暂无已采集基本面资料。'));
   const full=section(body,'完整资料');
   for(const [side,label] of Object.entries(sides)){const list=r.intel.filter(x=>x.side===side);if(list.length)fold(full,side==='home'?'主队完整情报':side==='away'?'客队完整情报':label,side,content=>textItems(content,list),lazy)}
   for(const [k,label] of Object.entries(tables)){const v=data[k];if(!validTable(v))continue;fold(full,'完整'+label,k,box=>table(box,v,k==='recent'||k==='h2h'?newest(v,v.rows):v.rows),lazy)}
   if(!full.children[1])full.append(n('p','vip-intel-meta','暂无完整资料。'));
   },lazy);
   detail.append(summary,body);card.append(detail);frag.append(card);
  }
  if(!rows.length)frag.append(n('div','empty','所选销售日期暂无赛事'));
  root.replaceChildren(frag);
 }

 // Compact, read-only intelligence workspace. No new network requests or prediction calls.
 function fixturePhase(match,now=Date.now()){
  if(match.settlement||match.supabase_verified_score?.ft)return 'finished';
  const start=Date.parse(kick(match.kickoff).replace(' ','T')+':00+08:00');
  return Number.isFinite(start)&&start>now?'upcoming':'started';
 }
 function coverage(rows){return {total:rows.length,basic:rows.filter(r=>r.structured&&Object.keys(r.structured.comparisons||{}).length+Object.keys(r.structured.tables||{}).length>0).length,intel:rows.reduce((sum,r)=>sum+r.count,0)}}
 function createWorkspace(root,{fixture,signature,clock=()=>Date.now(),scroll=()=>window.scrollY,go=y=>window.scrollTo({top:y,behavior:'instant'})}){
  let rows=[],filter='upcoming',selected=null,listScroll=0,detailSignature=null;
  const list=n('div','intel-work-list'),overview=n('div','intel-overview'),filters=n('div','intel-filter'),entries=n('div','intel-entries'),detail=n('div','intel-detail-view'),notice=n('p','intel-disclaimer','赛前情报仅供参考。');
  const phaseNames={upcoming:'未开赛',started:'进行中 / 待核验',finished:'已完赛'};
  const buttons={},counts={},metricValues={};
  for(const [k,title] of [['total','赛事总数'],['basic','基本面收录'],['intel','文字情报']]){const cell=n('div','intel-overview-cell'),v=n('strong','','—');metricValues[k]=v;cell.append(v,n('span','',title));overview.append(cell)}
  for(const [k,title] of Object.entries(phaseNames)){const b=n('button','intel-filter-button');b.type='button';const number=n('span','intel-filter-count');counts[k]=number;b.append(n('span','',title),number);b.onclick=()=>{filter=k;showList();go(0)};buttons[k]=b;filters.append(b)}
  const pregameNotice=n('aside','intel-pregame-notice');
  pregameNotice.append(n('strong','','赛前说明'),n('p','','比赛日 12:00（北京时间）起，赛前情报分批更新，赛后冻结存档。'));
  list.append(pregameNotice,overview,filters,entries);root.replaceChildren(list,detail,notice);detail.hidden=true;
  const cards=new Map();
  function compactMatch(parent,match,phase){
   const meta=n('div','intel-match-meta');meta.append(n('span','',String(match.match_no||'')+' · '+String(match.league||'—')),n('span','',kick(match.kickoff).slice(5)||'时间待确认'));
   const holder=n('div');fixture(holder,match);
   const teamNodes=[...holder.querySelectorAll('.team-list .team')];
   const pair=n('div','intel-team-pair');
   for(let i=0;i<2;i++){
    if(i===1)pair.append(n('strong','intel-versus',phase==='finished'?(match.settlement?.ft||match.supabase_verified_score?.ft||'完赛'):'VS'));
    const team=teamNodes[i]||n('span','',i===0?match.home:match.away);pair.append(team);
   }
   parent.append(meta,pair);
  }
  function listRow(r,phase){
   const b=n('button','intel-list-row');b.type='button';const id=String(r.match.source_id);b.dataset.intelKey=id;
   compactMatch(b,r.match,phase);
   const bottom=n('div','intel-row-bottom'),tags=n('span','intel-row-tags');
   if(r.structured&&coverage([r]).basic)tags.append(n('span','intel-available','基本面分析'));
   if(r.count)tags.append(n('span','',r.count+'条情报'));
   if(!tags.children.length&&normalizeFactors(r.sixFactors).some(x=>x.kind!=='unavailable'))tags.append(n('span','','要素分析'));
   if(!tags.children.length&&phase==='upcoming')tags.append(n('span','','情报待更新'));
   if(phase==='started')tags.append(n('span','','赛前资料已冻结'));
   if(phase==='finished')tags.append(n('span','','赛前存档'));
   bottom.append(tags,n('span','intel-open','查看分析 ›'));b.append(bottom);b.onclick=()=>open(id);return b;
  }
  function syncList(){
   const stats=coverage(rows),phases={upcoming:[],started:[],finished:[]},now=clock();
   for(const r of rows)phases[fixturePhase(r.match,now)].push(r);
   for(const k of Object.keys(metricValues))metricValues[k].textContent=k==='basic'&&stats.total>0&&stats.basic===0?'待补充':String(stats[k]);
   for(const k of Object.keys(buttons)){counts[k].textContent=String(phases[k].length);buttons[k].setAttribute('aria-pressed',String(k===filter));buttons[k].classList.toggle('selected',k===filter)}
   const desired=[];
   for(const r of phases[filter]){
    const id=String(r.match.source_id),key=signature(r)+'|'+filter,old=cards.get(id);
    if(old?.key===key)desired.push(old.node);
    else{const node=listRow(r,filter);cards.set(id,{key,node});desired.push(node)}
   }
   const ids=new Set(rows.map(r=>String(r.match.source_id)));for(const id of cards.keys())if(!ids.has(id))cards.delete(id);
   if(!desired.length){if(entries.children.length!==1||!entries.firstElementChild?.classList.contains('intel-empty'))entries.replaceChildren(n('div','intel-empty','当前分类暂无赛事'));return}
   const keep=new Set(desired);for(const node of [...entries.children])if(!keep.has(node))node.remove();
   desired.forEach((node,i)=>{if(entries.children[i]!==node)entries.insertBefore(node,entries.children[i]||null)});
  }
  function showList(){selected=null;detailSignature=null;detail.replaceChildren();detail.hidden=true;list.hidden=false;syncList()}
  function buildDetail(r){
   const oldFolds=new Map([...detail.querySelectorAll('.vip-intel-fold')].map(d=>[d.dataset.intelFold,d.open]));
   const oldScroll=scroll(),oldAnchor=[...detail.querySelectorAll('h3,h4,.vip-intel-item')].find(x=>x.getBoundingClientRect().height>0&&x.getBoundingClientRect().bottom>0);
   const anchorText=oldAnchor?.textContent,anchorTop=oldAnchor?.getBoundingClientRect().top;
   const back=n('button','intel-back','‹ 返回赛事列表');back.type='button';back.onclick=()=>{showList();go(listScroll)};
   const header=n('div','intel-detail-header');compactMatch(header,r.match,fixturePhase(r.match,clock()));
   const page=n('div','intel-detail-unified');
   renderSixFactors(page,r);
   const temp=n('div');render(temp,[r],()=>{},{lazy:true});
   const content=temp.querySelector('.vip-intel-details');content._mountIntel();
   const sections=[...temp.querySelector('.vip-intel-body').children];
   const byTitle=title=>sections.find(sec=>sec.firstElementChild?.textContent===title);
   const quick=byTitle('核心情报速览'),base=byTitle('可视化基本面'),model=byTitle('九十刻度模型研判'),full=byTitle('完整资料');
   if(quick?.querySelector('.vip-intel-highlight')){
    quick.firstElementChild.textContent='核心情报提点';page.append(quick);
   }
   const details=n('div','intel-detail-materials');
   if(base){
    const nested=[...base.querySelectorAll(':scope > .vip-intel-section')];
    if(nested.length){
     fold(details,'基本面资料速览','basic-preview',box=>{box.append(...nested)},true);
     for(const node of nested)node.remove();
    }
    if(base.querySelector('.vip-intel-charts')){
     base.firstElementChild.textContent='基本面实力对比';page.append(base);
    }
   }
   if(model)page.append(model);
   const fullFolds=full?[...full.children].filter(node=>node.classList.contains('vip-intel-fold')):[];
   if(details.children.length||fullFolds.length){
    const material=section(page,'详细赛事资料');
    if(details.children.length)material.append(details);
    material.append(...fullFolds);
   }
   if(!page.children.length)page.append(n('p','intel-empty',fixturePhase(r.match,clock())==='upcoming'?'赛前分析待更新':'本场暂无赛前分析记录。'));
   detail.replaceChildren(back,header,page);
   for(const d of detail.querySelectorAll('.vip-intel-fold'))if(oldFolds.get(d.dataset.intelFold)){d._mountIntel?.();d.open=true}
   if(anchorText){const next=[...detail.querySelectorAll('h3,h4,.vip-intel-item')].find(x=>x.textContent===anchorText&&x.getBoundingClientRect().height>0);if(next)go(scroll()+next.getBoundingClientRect().top-anchorTop);else go(oldScroll)}
  }
  function open(id){
   const r=rows.find(x=>String(x.match.source_id)===String(id));if(!r)return;
   if(selected===null)listScroll=scroll();
   selected=String(id);list.hidden=true;detail.hidden=false;buildDetail(r);detailSignature=signature(r);go(0);
  }
  function update(nextRows){
   rows=nextRows;syncList();
   if(selected!==null){const r=rows.find(x=>String(x.match.source_id)===selected);if(!r){showList();go(listScroll);return}
    const key=signature(r);if(key!==detailSignature){buildDetail(r);detailSignature=key}
   }
  }
  function setNotice(message='赛前情报仅供参考。'){notice.textContent=message}
  return {update,open,setNotice};
 }
 return {normalize,normalizeFactors,renderSixFactors,read,endpointOk,render,createWorkspace,fixturePhase,coverage,publishedModelSummary,highlights,tone,recentGroups,futureRows,createReadCache,linkedHighlights,linkedDirection};
};
if(typeof module!=='undefined'&&module.exports)module.exports=createIntel();else window.engine4VipIntel=createIntel();
