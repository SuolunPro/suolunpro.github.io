const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),test=require('node:test');
const html=fs.readFileSync('index.html','utf8'),script=html.split('<script>')[1].split('</script>')[0];
const cross=script.slice(script.indexOf('    // BEGIN CROSS-DAY DEFAULT'),script.indexOf('    // END CROSS-DAY DEFAULT'));
const date=script.slice(script.indexOf('    function sevenGoalDate('),script.indexOf('    function liveSevenGoal('));
const {chooseAutomaticSale,hasUnfinishedSale}=vm.runInNewContext(cross+date+';({chooseAutomaticSale,hasUnfinishedSale})');
const get=day=>JSON.parse(fs.readFileSync('data/engine4/sales/'+day+'.json','utf8'));
const old=get('2026-12-28'),latest=get('2026-12-29');
const midnight=Date.parse('2026-12-29T00:58:00+08:00');
// The sales archive is updated after settlement. Re-create its as-of state at
// the test's fixed midnight cut rather than using results verified later.
for(const match of old.matches){
 if(Date.parse(match.settlement?.verified_at)>midnight){delete match.settlement;delete match.result_verification;}
}
test('actual Dec 28 and 29 archives: before late games finish, retain Dec 28',async()=>{
  assert(hasUnfinishedSale(old,midnight));
  const result=await chooseAutomaticSale(latest,'2026-12-29',midnight,async day=>day===old.sale_day?old:null);
  assert.equal(result.sale_day,'2026-12-28');
  assert.equal(result.matches.length,4);
});
test('advance once every late fixture is verified',async()=>{
  const done=structuredClone(old);
  done.matches.forEach(m=>{m.result_verification={status:'VERIFIED'};m.settlement={scope:'90min_regular_ft',ft:'1:1'};});
  assert(!hasUnfinishedSale(done,midnight));
  assert.equal((await chooseAutomaticSale(latest,'2026-12-29',midnight,async()=>done)).sale_day,'2026-12-29');
});
test('no permanent late-result pin or postponed-fixture pin',async()=>{
  assert(!hasUnfinishedSale(old,Date.parse('2026-12-29T09:00:00+08:00')));
  const delayed={sale_day:'2026-12-28',matches:[{kickoff:'2026-12-29 04:45',result_verification:{status:'POSTPONED'}}]};
  assert(!hasUnfinishedSale(delayed,midnight));
  assert.equal((await chooseAutomaticSale(latest,'2026-12-29',midnight,async()=>delayed)).sale_day,'2026-12-29');
});
test('forward early preview remains available and current active sale has priority',async()=>{
  const future={sale_day:'2026-12-30',matches:[]};
  const today={sale_day:'2026-12-29',matches:[{kickoff:'2026-12-29 16:45'}]};
  const resolved=await chooseAutomaticSale(future,'2026-12-29',Date.parse('2026-12-29T11:00:00+08:00'),async day=>day===old.sale_day?old:today);
  assert.equal(resolved.sale_day,today.sale_day);
  assert.equal((await chooseAutomaticSale(future,'2026-12-29',Date.parse('2026-12-29T23:00:00+08:00'),async()=>today)).sale_day,future.sale_day);
});
test('explicit date selection bypasses automatic carryover, including newer day',()=>{
 const handler=script.slice(script.indexOf("    $('day-select').onchange="),script.indexOf("    $('refresh').onclick="));
 const c={active:'胜平负',$:()=>({}),sharedVipIntel:null,intelFocusId:null,selectedDay:'2026-12-28',followLatestDay:true,renderRollingHitRate(){},load(){}};
 const node={};c.$=()=>node;vm.runInNewContext(handler,c);
 node.onchange({target:{value:'2026-12-29'}});
 assert.equal(c.selectedDay,'2026-12-29');assert.equal(c.followLatestDay,false);
 assert(script.includes('if(followLatestDay){'));
});
test('homepage guides early and live analysis with collapsible pre-match freeze explanation',()=>{
 const header=html.match(/<header class="hero">([\s\S]*?)<\/header>/)[1];
 assert(header.indexOf('class="brandbar"')<header.indexOf('id="prediction-guide"'));
 assert(header.indexOf('id="prediction-guide"')<header.indexOf('id="models"'));
 const guide=header.match(/<details class="prediction-guide" id="prediction-guide">([\s\S]*?)<\/details>/)[1];
 assert.match(guide,/<summary[^>]*>.*赛前动态研判 · 赛前冻结 · 赛后核验/);
 assert.match(guide,/早盘研判为初步参考/);
 assert.match(guide,/临场研判结合可获得的最新盘口、基本面及情报动态更新/);
 assert.match(guide,/平日最迟22:00、周末最迟23:00/);
 assert.match(guide,/如更早停售或开赛，则提前冻结/);
 assert.match(guide,/并不代表命中率一定更高/);
});
