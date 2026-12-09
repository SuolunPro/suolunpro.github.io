/* No credentials or intelligence bundled. */
const createIntel=function createIntel(){
 const sides={home:'主队情报',away:'客队情报',neutral:'中立情报'},cats={injury:'伤停与阵容',form:'近期状态',motivation:'战意与赛程',venue:'主客场优势',h2h:'历史交锋',other:'其他关键情报'},charts={strength:'综合实力',recent_form:'近期状态',attack:'进攻能力',defense:'防守能力'},tables={recent:'近期战绩',standings:'积分排名',injuries:'伤停名单',h2h:'历史交锋',future:'未来赛程',odds:'赔率变化'};
 const iso=v=>typeof v==='string'&&Number.isFinite(Date.parse(v)),str=v=>typeof v==='string'&&!!v.trim(),dayOk=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||''),kick=v=>String(v??'').replace('T',' ').slice(0,16);
 const endpointOk=v=>typeof v==='string'&&/^https:\/\/zssourkgabcxibggwhqm\.supabase\.co\/functions\/v1\/[a-z0-9-]+$/.test(v);
 function normalize(d,matches,day){
  if(!dayOk(day)||d?.sale_day!==day||d.ok!==true||d.used_in_model!==false||!Array.isArray(d.matches)||d.match_count!==d.matches.length)throw Error('INVALID_INTEL');
  const map=new Map(matches.map(m=>[String(m.source_id),m])),seen=new Set();
  const rows=d.matches.map(f=>{
   const id=String(f.match_id),m=map.get(id);
   if(!m||seen.has(id)||f.sale_day!==day||String(f.match_no)!==String(m.match_no)||f.home_team!==m.home||f.away_team!==m.away||f.league!==m.league||Date.parse(f.kickoff_at)!==Date.parse(kick(m.kickoff).replace(' ','T')+':00+08:00')||f.used_in_model!==false||!Array.isArray(f.items)||f.count!==f.items.length||!iso(f.captured_at))throw Error('INVALID_INTEL');
   seen.add(id);
   const intel=f.items.map(x=>{
    if(!x||!['home','away','unknown'].includes(x.side)||!str(x.category)||!str(x.title)||!str(x.body)||!iso(x.captured_at))throw Error('INVALID_INTEL');
    return {side:x.side==='unknown'?'neutral':x.side,category:x.category,title:x.title,body:x.body,captured_at:x.captured_at,source:'拉澳（第三方资料，未独立核实）'};
   });
   return {match:m,count:f.count,captured_at:f.captured_at,intel,structured:f.structured};
  });
  if(d.count!==rows.reduce((sum,r)=>sum+r.count,0))throw Error('INVALID_INTEL');
  return rows;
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
 const n=(tag,cls,txt)=>{const x=document.createElement(tag);if(cls)x.className=cls;if(txt!=null)x.textContent=String(txt);return x};
 const time=v=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(v));
 function render(root,rows,fixture){
  const frag=document.createDocumentFragment();
  for(const r of rows){
   const card=n('article','card vip-intel-card'),detail=n('details','vip-intel-details'),summary=n('summary','vip-intel-summary'),body=n('div','vip-intel-body');
   fixture(summary,r.match);summary.append(n('small','vip-intel-meta',`${r.count}条情报 · 采集更新 ${time(r.captured_at)}（北京时间）`));
   for(const [side,label] of Object.entries(sides)){
    const list=r.intel.filter(x=>x.side===side);if(!list.length)continue;
    const sec=n('section','vip-intel-section');sec.append(n('h3','',label));
    for(const cat of new Set(list.map(x=>x.category))){const name=Object.hasOwn(cats,cat)?cats[cat]:cat;
     const items=list.filter(x=>x.category===cat);if(!items.length)continue;sec.append(n('h4','',name));
     for(const x of items){const item=n('article','vip-intel-item');item.append(n('strong','',x.title),n('p','vip-intel-copy',x.body),n('small','vip-intel-meta',[x.source&&'来源：'+x.source,'采集：'+time(x.captured_at),x.published_at&&'发布：'+time(x.published_at)].filter(Boolean).join(' · ')));sec.append(item)}
    }body.append(sec);
   }
   for(const [k,label] of Object.entries(charts)){
    const v=r.structured?.comparisons?.[k];if(!v||![v.home,v.away,v.scale_max].every(Number.isFinite)||Math.min(v.home,v.away)<0||v.scale_max<=0||Math.max(v.home,v.away)>v.scale_max)continue;
    const sec=n('section','vip-intel-section');sec.append(n('h4','',label));
    for(const [side,value] of [['主队',v.home],['客队',v.away]]){const row=n('div','vip-intel-bar-row'),track=n('span','vip-intel-track'),bar=n('span','vip-intel-bar');bar.style.width=(100*value/v.scale_max)+'%';track.append(bar);row.append(n('span','',side),track,n('strong','',value));sec.append(row)}body.append(sec);
   }
   for(const [k,label] of Object.entries(tables)){
    const v=r.structured?.tables?.[k],scalar=x=>typeof x==='string'||(typeof x==='number'&&Number.isFinite(x));if(!Array.isArray(v?.columns)||!v.columns.length||!v.columns.every(str)||!Array.isArray(v.rows)||!v.rows.length||!v.rows.every(row=>Array.isArray(row)&&row.length===v.columns.length&&row.every(scalar)))continue;
    const sec=n('section','vip-intel-section'),wrap=n('div','vip-intel-scroll'),table=n('table','vip-intel-table'),head=n('thead'),tr=n('tr'),tbody=n('tbody');sec.append(n('h4','',label));v.columns.forEach(c=>tr.append(n('th','',c)));head.append(tr);table.append(head);v.rows.forEach(row=>{const tr=n('tr');row.forEach(c=>tr.append(n('td','',c)));tbody.append(tr)});table.append(tbody);wrap.append(table);sec.append(wrap);body.append(sec);
   }
   detail.append(summary,body);card.append(detail);frag.append(card);
  }
  if(!rows.length)frag.append(n('div','empty','所选销售日期暂无已授权情报'));root.replaceChildren(frag);
 }
 return {normalize,read,endpointOk,render};
};
if(typeof module!=='undefined'&&module.exports)module.exports=createIntel();else window.engine4VipIntel=createIntel();
