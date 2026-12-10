/* No credentials or intelligence bundled. */
const createIntel=function createIntel(){
 const sides={home:'主队情报',away:'客队情报',neutral:'中立情报'},cats={injury:'伤停与阵容',form:'近期状态',motivation:'战意与赛程',venue:'主客场优势',h2h:'历史交锋',other:'其他关键情报'},charts={strength:'综合实力',recent_form:'近期状态',attack:'进攻能力',defense:'防守能力'},tables={recent:'近期战绩',standings:'积分排名',injuries:'伤停名单',h2h:'历史交锋',future:'未来赛程',odds:'赔率变化'};
 const iso=v=>typeof v==='string'&&Number.isFinite(Date.parse(v)),str=v=>typeof v==='string'&&!!v.trim(),dayOk=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||''),kick=v=>String(v??'').replace('T',' ').slice(0,16);
 const endpointOk=v=>typeof v==='string'&&/^https:\/\/zssourkgabcxibggwhqm\.supabase\.co\/functions\/v1\/[a-z0-9-]+$/.test(v);
 // Only explicit, verified aliases for the same competition are interchangeable.
 const leagueKey=v=>v==='欧罗巴'||v==='欧罗巴杯'?'欧罗巴杯':v;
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
   rows.push({match:m,count:f.count,captured_at:f.captured_at,intel,structured:f.structured});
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
 function linkedHighlights(items){
  // Show source titles verbatim, not generated judgments or cold-warning scores.
  return highlights(items).slice(0,3).map(x=>({side:x.side,label:x.side==='home'?'主队':x.side==='away'?'客队':'中立',title:x.title}));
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
 function fold(parent,label,key){const d=n('details','vip-intel-fold');d.dataset&&(d.dataset.intelFold=key);d.append(n('summary','',label));const content=n('div','vip-intel-fold-body');d.append(content);parent.append(d);return content}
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
 function render(root,rows,fixture){
  const frag=document.createDocumentFragment();
  for(const r of rows){
   const card=n('article','card vip-intel-card'),detail=n('details','vip-intel-details'),summary=n('summary','vip-intel-summary'),body=n('div','vip-intel-body');
   fixture(summary,r.match);summary.append(n('small','vip-intel-meta',r.count?r.count+'条情报':'暂无文字情报'));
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
   for(const [side,label] of Object.entries(sides)){const list=r.intel.filter(x=>x.side===side);if(list.length)textItems(fold(full,side==='home'?'主队完整情报':side==='away'?'客队完整情报':label,side),list)}
   for(const [k,label] of Object.entries(tables)){const v=data[k];if(!validTable(v))continue;const box=fold(full,'完整'+label,k);table(box,v,k==='recent'||k==='h2h'?newest(v,v.rows):v.rows)}
   if(!full.children[1])full.append(n('p','vip-intel-meta','暂无完整资料。'));
   detail.append(summary,body);card.append(detail);frag.append(card);
  }
  if(!rows.length)frag.append(n('div','empty','所选销售日期暂无赛事'));
  const sources=[...new Set(rows.flatMap(r=>r.intel.map(x=>x.source)).filter(str))];
  if(sources.length)frag.append(n('footer','vip-intel-meta','资料提供：'+sources.join('、')));
  root.replaceChildren(frag);
 }
 return {normalize,read,endpointOk,render,highlights,tone,recentGroups,futureRows,createReadCache,linkedHighlights};
};
if(typeof module!=='undefined'&&module.exports)module.exports=createIntel();else window.engine4VipIntel=createIntel();
