const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const html=fs.readFileSync('index.html','utf8');
const src=html.slice(html.indexOf('function renderStandardModule('),html.indexOf('let refreshInFlight',html.indexOf('function renderStandardModule(')));
function display(row,active='胜平负'){
  const messages=[];
  const render=Function('active','retainedModuleNote','el','verdict',src+';return renderStandardModule')(active,()=>false,(tag,cls,text)=>text,()=>{});
  render({append:text=>messages.push(text)},row);
  return messages[0];
}
const preview={early_sale_preview:true,spf:null,rqspf:[1.95,4,2.66],
  sp_evidence:{spf:{reason:'BOTH_QUOTES_UNAVAILABLE'}},
  prediction:{modules:{胜平负:{status:'COLLECTION_FAILED'},让球:{status:'COLLECTION_FAILED'}}}};
test('handicap-only preview displays 未开售 for SPF',()=>{
  assert.equal(display(preview),'未开售');
  assert.equal(display({...preview,prediction:{modules:{胜平负:{status:'NOT_ON_SALE'}}}}),'未开售');
});
test('other collection failures remain visible',()=>{
  for(const diff of [{early_sale_preview:false},{rqspf:null},{rqspf:[0,0,0]},{spf:[2,3,4]},
    {sp_evidence:{spf:{reason:'SP_STALE_OR_OUTSIDE_SALE'}}}])
    assert.equal(display({...preview,...diff}),'采集失败');
  assert.equal(display(preview,'让球'),'采集失败');
});
