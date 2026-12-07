const sides=['胜','平','负'];
const firms=['澳门','皇冠','Bet365'];
export const stamp=value=>typeof value==='string'
  ? Date.parse(value.replace(' ','T')+(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)?'':'+08:00')):NaN;
export const dayAt=ms=>new Date(ms+28800000).toISOString().slice(0,10);
export const iso=ms=>new Date(ms).toISOString();
export const validDay=day=>typeof day==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(day)
  && Number.isFinite(Date.parse(day))&&new Date(day).toISOString().slice(0,10)===day;
export const validIdentity=m=>/^\d{3}$/.test(String(m?.match_no??''))
  &&Boolean(m?.source_id&&m?.home&&m?.away)&&!/PENDING|CONFLICT/i.test(m.identity_status??'');
const probs=m=>m.prediction?.modules?.['胜平负'];
const alarm=m=>m.prediction?.modules?.['冷门预警'];
export function warned(m){
  return m.prediction?.cold_cycle_featured_excluded===true||Boolean(alarm(m)?.triggered&&
    ['E_GROUP_COLD_WARNING_V1_0','HIGH_PRECISION_UPSET_V1_1'].includes(alarm(m).model));
}
export function saleEnd(day,m={}) {
  const n=new Date(day).getUTCDay();
  return Math.min(stamp(day+' '+([0,6].includes(n)?'23':'22')+':00:00'),
    ...[m.kickoff,m.sale_end,m.sale_end_at,m.stop_sale_at].map(stamp).filter(Number.isFinite));
}
const fresh=(v,at,minutes)=>{const t=stamp(v);return t<=at&&at-t<=minutes*60000};
const sideOdds=(m,outcomes)=>outcomes.map(s=>{
  const p=m.spf?.[sides.indexOf(s)];
  return Number.isFinite(p)&&p>1?p:null;
});
function selection(day,m,channel,outcomes,at,source) {
  return {sale_day:day,match_no:String(m.match_no),source_id:String(m.source_id),home:m.home,away:m.away,
    league:m.league??null,kickoff:iso(stamp(m.kickoff)),locked_at:iso(at),channel,
    picks:outcomes,odds:sideOdds(m,outcomes),cohort:'prospective',
    evidence:{source,forecast_at:m.predicted_at,quote:m.sp_evidence?.spf?.captured_at??null}};
}
function prematch(day,m,at){
  return validIdentity(m)&&Number.isFinite(stamp(m.kickoff))&&stamp(m.predicted_at)<=at
    &&at<saleEnd(day,m)&&!m.settlement?.ft&&m.result_verification?.status!=='VERIFIED';
}
export function confident(day,m,at,source){
  if(!prematch(day,m,at)||warned(m)||m.data_quality?.spf===false||/PENDING|CONFLICT/i.test(m.sp_evidence?.spf?.reason??''))return null;
  const p=probs(m),top=p?.top1;
  if(!['胜','负'].includes(top)||!Array.isArray(p.top2)||p.top2.length!==2||
    p.top2[0]!==top||p.top2[1]!=='平'||!Number.isFinite(p.probabilities?.[top])||
    p.probabilities[top]<=.62||p.probabilities[top]>1)return null;
  return {...selection(day,m,'single',[top],at,source),probability:p.probabilities[top]};
}
function asian(value){
  if(typeof value!=='string')return null;
  const m=value.trim().match(/^(\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?)\s+(\d+(?:\.\d+)?)$/);
  if(!m)return null;
  const numbers=m[2].replace(/^[+-]/,'').split('/').map(Number);
  const data=[Number(m[1]),numbers.reduce((a,b)=>a+b)/numbers.length*(m[2].startsWith('-')?-1:1),Number(m[3])];
  return data[0]>0&&data[2]>0?data:null;
}
function quote(m,q,at){
  if(!q||q.retained||/STALE|CONFLICT|UNAVAILABLE|PENDING|TIMEOUT|MISMATCH|FAILED/i.test(q.status??'')||
    !fresh(q.captured_at??m.market?.captured_at,at,30))return null;
  const time=String(q.time??'');
  const age=time.match(/^(\d+)\s*(秒钟?|分钟?|小时|天)前$/);
  if(!['刚刚','即时'].includes(time)&&(!age||Number(age[1])*({秒:1,秒钟:1,分:60,分钟:60,小时:3600,天:86400})[age[2]]>=86400))return null;
  const a=asian(q.initial),b=asian(q.current);
  return a&&b?[a,b]:null;
}
export function drawChallenge(day,m,available,decision,source){
  const at=stamp(m.predicted_at),h=m.prediction?.modules?.['让球'],p=probs(m);
  if(!prematch(day,m,available)||available>decision||m.handicap!==-1||m.handicap_conflict||
    m.data_quality?.rqspf===false||/PENDING|CONFLICT/i.test(m.sp_evidence?.rqspf?.reason??'')||
    m.module_retention?.['让球']||h?.top2?.length!==2||new Set(h.top2).size!==2||
    h.top2.some(s=>!['让胜','让平','让负'].includes(s))||
    (h.top1??h.top2[0])!=='让负'||h.top2[0]!=='让负'||!sides.includes(p?.top1)||
    m.market_retention||m.market?.requests_succeeded===0||!fresh(m.market?.captured_at,at,30)||
    /MISMATCH|UNVERIFIED/i.test(m.identity_status??'')||m.data_quality?.asia===false)return null;
  const totals=firms.map(f=>quote(m,m.market.over_under?.[f],at)).filter(Boolean);
  if(totals.filter(([a,b])=>a[1]===b[1]&&b[2]<a[2]&&b[0]>a[0]).length<2)return null;
  const macau=quote(m,m.market.asia?.澳门,at);
  if(macau){
    const [a,b]=macau;
    const sign=Math.sign(a[1])||(a[0]<a[2]?1:a[2]<a[0]?-1:0);
    const i=sign===1?0:2;
    if(sign&&a[1]===b[1]&&b[i]-a[i]>1e-8)return null;
  }
  const directions=p.top1==='平'?['平']:['平',p.top1==='胜'?'负':'胜'];
  return selection(day,m,'draw',directions,decision,source);
}
export function handicapChallenge(row,m,visible,source){
  const side=row.handicap===1&&row.direction==='让胜'?'胜':row.handicap===-1&&row.direction==='让负'?'负':null;
  const locked=stamp(row.locked_at);
  if(!side||row.cohort!=='prospective'||!prematch(row.sale_day,m,visible)||
    String(m.match_no)!==row.match_no||String(m.source_id)!==row.source_id||
    m.home!==row.home||m.away!==row.away||m.handicap!==row.handicap||
    stamp(m.predicted_at)!==locked||visible<locked)return null;
  return selection(row.sale_day,m,'handicap',['平',side],visible,source);
}
export function displayChallenges(rows){
  const groups=new Map();
  for(const row of rows){
    const k=row.sale_day+'/'+row.match_no+'/'+row.cohort;
    const group=groups.get(k)??[];
    group.push(row);groups.set(k,group);
  }
  return [...groups.values()].map(group=>{
    group.sort((a,b)=>stamp(a.locked_at)-stamp(b.locked_at)||a.channel.localeCompare(b.channel));
    const first=group[0],sig=r=>JSON.stringify([...r.picks].sort());
    if(group.some(r=>r.cancelled||r.source_id!==first.source_id||r.home!==first.home||r.away!==first.away||sig(r)!==sig(first)))return null;
    return first;
  }).filter(Boolean);
}
export function settled(row,m){
  const v=m?.settlement;
  if(!validIdentity(m)||String(m.match_no)!==row.match_no||String(m.source_id)!==row.source_id||
    m.home!==row.home||m.away!==row.away||m.result_verification?.status!=='VERIFIED'||
    v?.scope!=='90min_regular_ft'||!/^\d{1,2}:\d{1,2}$/.test(v.ft)||
    !(stamp(v.verified_at)>Math.max(stamp(m.kickoff),stamp(row.kickoff))))return null;
  const [a,b]=v.ft.split(':').map(Number);
  return {ft:v.ft,verified_at:v.verified_at,hit:row.picks.includes(a>b?'胜':a<b?'负':'平')};
}
