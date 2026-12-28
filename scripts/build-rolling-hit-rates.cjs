const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repo = path.join(__dirname, '..');
const archive = path.join(repo, 'data', 'engine4');
const timezone = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit'});
const ranks = {'胜平负':2,'让球':2,'半全场':3,'比分':4,'总进球':3};
const time = value => typeof value === 'string'
  ? Date.parse(value.replace(' ','T') + (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? '' : '+08:00'))
  : NaN;
const outcome = diff => diff > 0 ? '胜' : diff < 0 ? '负' : '平';
const parseScore = value => /^\d+\s*:\s*\d+$/.test(value ?? '') ? value.split(':').map(Number) : null;
const read = filename => JSON.parse(fs.readFileSync(filename,'utf8'));
const optional = filename => fs.existsSync(filename) ? read(filename) : null;
const fixtureNo = m => String(m.match_no).padStart(3,'0');

function productionRules() {
  const html = fs.readFileSync(path.join(repo,'index.html'),'utf8');
  const start = html.indexOf('    // BEGIN ENGINE4 EVALUATORS\n');
  const end = html.indexOf('    // END ENGINE4 EVALUATORS\n');
  if (start < 0 || end <= start) throw Error('Production evaluator block is missing');
  const rules = vm.runInNewContext(html.slice(start,end) + '\n({visibleGreenPrediction,greenResult,marginPrediction,marginScore,marginHit,ouPrediction,ouResult,highOddsPicks,highOddsResult,HIGH_ODDS_WARNING_GUARD_START})');
  return rules;
}

function rankedHit(m, name, count, ft, correct) {
  const node = m.prediction.modules?.[name];
  if (node?.status === 'NOT_ON_SALE') return null;
  const picks = correct ?? node?.['top'+count];
  if (!Array.isArray(picks) || picks.length < count || new Set(picks.slice(0,count)).size !== count) return null;
  const [home, away] = ft;
  const ht = parseScore(m.settlement.ht);
  let actual;
  switch(name) {
    case '胜平负': actual = outcome(home-away); break;
    case '让球':
      if (!Number.isInteger(m.handicap) || (node?.handicap != null && node.handicap !== m.handicap)) return null;
      actual = '让'+outcome(home-away+m.handicap); break;
    case '半全场':
      if (!ht || ht[0]>home || ht[1]>away) return null;
      actual = outcome(ht[0]-ht[1])+'-'+outcome(home-away); break;
    case '比分': actual = home+':'+away; break;
    case '总进球': actual = home+away>=7 ? '7+' : home+away; break;
  }
  return picks.slice(0,count).includes(actual);
}

function withoutResult(m,manual) {
  const pre={...m,settlement:undefined,result_verification:undefined};
  const warning=pre.prediction.modules?.['冷门预警'];
  const formal=warning?.status==='TRIGGERED' && warning.triggered===true && ['主队不胜','主队不败','分胜负'].includes(warning.direction);
  if (formal) delete pre.manual_cold_warning;
  else {
    const row=manual?.warnings?.find(w=>fixtureNo(w)===fixtureNo(m) && String(w.source_id)===String(m.source_id)
      && w.status==='MANUAL_REVIEW_WARNING');
    if (row) pre.manual_cold_warning=row;
  }
  return pre;
}

function build(asOf) {
  const rules = productionRules();
  const latest = read(path.join(archive,'latest.json'));
  const corrected = optional(path.join(archive,'rolling-hit-rates-frozen.json')) ?? {};
  const totals = Object.fromEntries(
    [...Object.keys(ranks),'分差研判','大小球研判','绿色场次','高赔挑战','反热门双选','6球／7+进球关注','大小球精选','双方是否进球精选','单队进球精选','半场进球精选','总进球双选精选','半全场双选'].map(name=>[name,{hit:0,total:0}])
  );
  totals['高赔挑战'].high_hit=0;
  const seen = new Set();
  const backup = {eligible:0, predicted:0, score_top4:{hit:0,total:0}, margin:{hit:0,total:0}};
  function record(name,hit) {
    if (typeof hit !== 'boolean') return;
    totals[name].total++;
    totals[name].hit+=Number(hit);
  }

  const today = new Date(asOf+'T00:00:00Z');
  for(let age=29;age>=0;age--) {
    const day=new Date(today.getTime()-age*86400000).toISOString().slice(0,10);
    const sale=optional(path.join(archive,'sales',day+'.json')) ?? (latest.sale_day===day?latest:null);
    if (!sale) continue;
    if (sale.sale_day!==day || !Array.isArray(sale.matches)) throw Error('Invalid sales archive '+day);
    const manual=optional(path.join(archive,'manual-cold-warnings',day+'.json'));
    for (const m of sale.matches) {
      const ko=time(m.kickoff);
      const predicted=time(m.predicted_at);
      if (!/^\d{3}$/.test(fixtureNo(m)) || !m.home || !m.away || !(predicted<ko) ||
          (m.sale_end && !(predicted<=time(m.sale_end))) || m.prediction?.status!=='PREDICTED') continue;
      const backupScore=m.prediction.modules?.['比分']?.selection_rule==='WILLIAM_OU_SCORE_B_V1';
      if (predicted>=Date.parse('2026-12-04T04:28:00Z') && !(Array.isArray(m.spf)&&m.spf.length===3&&m.spf.every(p=>typeof p==='number'&&p>1&&p<1000))) {
        backup.eligible++;
        backup.predicted+=Number(backupScore);
      }
      if (m.result_verification?.status!=='VERIFIED' || m.settlement?.scope!=='90min_regular_ft' ||
          !(time(m.settlement.verified_at)>ko)) continue;
      const ft=parseScore(m.settlement.ft);
      if (!ft) continue;
      const key=day+'#'+fixtureNo(m);
      if (seen.has(key)) throw Error('Duplicate verified fixture '+key);
      seen.add(key);

      const verifiedFrozen=corrected[key];
      const frozen=verifiedFrozen?.source_id===String(m.source_id) ? verifiedFrozen : null;
      for(const [name,count] of Object.entries(ranks)) record(name,rankedHit(m,name,count,ft,frozen?.ranks?.[name]));
      const anti=m.anti_favorite_double;
      if(anti?.version===1&&anti.status!=='WITHDRAWN'&&time(anti.locked_at)<ko&&time(anti.predicted_at)<=time(anti.locked_at)&&
         Array.isArray(anti.picks)&&anti.picks.length===2&&anti.picks[0]==='平'&&['胜','负'].includes(anti.picks[1])){
        record('反热门双选',anti.picks.includes(outcome(ft[0]-ft[1])));
      }

      const goalLine=m.goal_line_selection;
      const goalLock=time(goalLine?.locked_at),goalPred=time(goalLine?.predicted_at);
      const goalCutoff=Math.min(ko,...['sale_end','sale_end_at','stop_sale_at'].filter(k=>m[k]).map(k=>time(m[k])));
      if(day>='2026-12-28'&&goalLine?.version===1&&['大2.5球','小2.5球'].includes(goalLine.direction)
        && goalLock>=Date.parse('2026-12-28T09:38:59Z')&&goalPred<=goalLock&&goalLock<goalCutoff){
        record('大小球精选',goalLine.direction==='大2.5球'?ft[0]+ft[1]>=3:ft[0]+ft[1]<=2);
      }

      const btts=m.btts_selection;
      const bt=time(btts?.locked_at),bp=time(btts?.predicted_at),dow=new Date(day+'T00:00:00Z').getUTCDay();
      const bEnd=Math.min(goalCutoff,ko-600000,Date.parse(day+'T'+([0,6].includes(dow)?'23':'22')+':00:00+08:00'));
      if(day>='2026-12-28'&&btts?.version===1&&btts.direction==='双方均有进球'&&bt>=Date.parse('2026-12-28T11:50:00Z')
         &&bp<=bt&&bt<bEnd&&new Date(bt+8*3600000).toISOString().slice(0,10)===day){
        record('双方是否进球精选',ft[0]>0&&ft[1]>0);
      }

      const team=m.team_goal_selection,tt=time(team?.locked_at),tp=time(team?.predicted_at);
      if(day>='2026-12-28'&&team?.version===1&&['主队大1.5球','客队大1.5球'].includes(team.direction)
         &&tt>=Date.parse('2026-12-28T12:33:07Z')&&tp<=tt&&tt<bEnd
         &&new Date(tt+8*3600000).toISOString().slice(0,10)===day){
        record('单队进球精选',(team.direction==='主队大1.5球'?ft[0]:ft[1])>=2);
      }

      const half=m.half_goal_selection,htLock=time(half?.locked_at),htPred=time(half?.predicted_at),ht=parseScore(m.settlement.ht);
      if(day>='2026-12-28'&&half?.version===1&&half.direction==='上半场大0.5球'
         &&htLock>=Date.parse('2026-12-28T14:28:15Z')&&htPred>=Date.parse('2026-12-28T14:28:15Z')&&htPred<=htLock&&htLock<bEnd
         &&new Date(htLock+8*3600000).toISOString().slice(0,10)===day&&ht&&ht[0]<=ft[0]&&ht[1]<=ft[1]){
        record('半场进球精选',ht[0]+ht[1]>=1);
      }

      const totalDouble=m.total_goal_double,tdLock=time(totalDouble?.locked_at),tdPred=time(totalDouble?.predicted_at);
      if(day>='2026-12-29'&&totalDouble?.version===1&&['1、2球','2、3球','3、4球'].includes(totalDouble.direction)
         &&tdLock>=Date.parse('2026-12-28T16:28:42Z')&&tdPred>=Date.parse('2026-12-28T16:28:42Z')&&tdPred<=tdLock&&tdLock<bEnd
         &&new Date(tdLock+8*3600000).toISOString().slice(0,10)===day){
        record('总进球双选精选',[Number(totalDouble.direction[0]),Number(totalDouble.direction[2])].includes(ft[0]+ft[1]));
      }

      const halfFullDouble=m.half_full_double,hfLock=time(halfFullDouble?.locked_at),hfPred=time(halfFullDouble?.predicted_at),hfHT=parseScore(m.settlement.ht);
      if(day>='2026-12-29'&&halfFullDouble?.version===1&&['胜胜＋平胜','负负＋平负'].includes(halfFullDouble.direction)
         &&hfLock>=Date.parse('2026-12-28T16:45:11Z')&&hfPred>=Date.parse('2026-12-28T16:45:11Z')&&hfPred<=hfLock&&hfLock<bEnd
         &&new Date(hfLock+8*3600000).toISOString().slice(0,10)===day&&hfHT&&hfHT[0]<=ft[0]&&hfHT[1]<=ft[1]){
        record('半全场双选',halfFullDouble.direction.split('＋').includes(outcome(hfHT[0]-hfHT[1])+outcome(ft[0]-ft[1])));
      }

      const seven=m.seven_goal_radar;
      if(day>='2026-12-26'&&seven?.version===2&&typeof seven.probability==='number'&&seven.probability>=.09&&seven.probability<=1&&
         time(seven.predicted_at)<=time(seven.locked_at)&&time(seven.locked_at)<ko){
        record('6球／7+进球关注',ft[0]+ft[1]>=6);
      }

      const pre=withoutResult(m,manual);
      const green=frozen && Object.hasOwn(frozen,'green') ? frozen.green : rules.visibleGreenPrediction(pre);
      record('绿色场次',rules.greenResult(m,green)?.hit);
      const ou=frozen && Object.hasOwn(frozen,'ou') ? frozen.ou : rules.ouPrediction(pre);
      record('大小球研判',rules.ouResult(m,ou)?.hit);
      const margin=frozen?.margin ?? rules.marginPrediction(pre);
      const score=margin.length ? rules.marginScore(m) : null;
      if (score) record('分差研判',margin.every(p=>rules.marginHit(p,score)));
      if (backupScore) {
        const hit=rankedHit(m,'比分',4,ft);
        if (typeof hit==='boolean') {
          backup.score_top4.total++;
          backup.score_top4.hit+=Number(hit);
        }
        if (score) {
          backup.margin.total++;
          backup.margin.hit+=Number(margin.every(p=>rules.marginHit(p,score)));
        }
      }
      const picks=rules.highOddsPicks(pre,day<rules.HIGH_ODDS_WARNING_GUARD_START?rules.HIGH_ODDS_WARNING_GUARD_START:day);
      const pick=frozen && Object.hasOwn(frozen,'high') ? frozen.high : (picks.find(p=>p.play==='胜平负') ?? picks[0]);
      if (pick) {
        const result=rules.highOddsResult(m,pick);
        record('高赔挑战',result?.hit);
        totals['高赔挑战'].high_hit+=Number(result?.highHit===true);
      }
    }
  }
  return {version:1, as_of:asOf, modules:totals, score_margin_backup:backup};
}

if (require.main===module) {
  const asOf=process.argv[2] ?? timezone.format(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || new Date(asOf+'T00:00:00Z').toISOString().slice(0,10)!==asOf) throw Error('Invalid window date');
  const destination=path.join(archive,'rolling-hit-rates.json');
  const output=JSON.stringify(build(asOf))+'\n';
  if (fs.existsSync(destination) && fs.readFileSync(destination,'utf8')===output) process.exit(0);
  const temp=destination+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,output);
  fs.renameSync(temp,destination);
}

module.exports={build,productionRules,withoutResult};

