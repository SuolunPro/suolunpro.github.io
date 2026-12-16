const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const script = fs.readFileSync(process.argv[2] || 'index.html', 'utf8')
  .split('<script>')[1].split('</script>')[0]
  .replace('navigation();initAuth();', '');

function dashboard() {
  const ids = new Map();
  const node = () => ({
    style: {},
    addEventListener() {},
    setAttribute() {},
    children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren() { this.children = []; },
  });
  const context = vm.createContext({
    document: {
      getElementById(id) {
        if (!ids.has(id)) ids.set(id, node());
        return ids.get(id);
      },
      createElement: node,
      createTextNode(textContent) { return {textContent}; },
      createDocumentFragment: node,
      addEventListener() {},
    },
    window: {addEventListener() {}},
    fetch: async () => ({ok: false}),
    setInterval() {},
  });
  vm.runInContext(script, context);
  vm.runInContext('active = "冷门预警";', context);
  return {
    render(matches) {
      context.matches = matches;
      vm.runInContext('report = {sale_day: "2026-12-04", matches}; render();', context);
    },
    text(id) { return ids.get(id).textContent; },
    cards() { return ids.get('matches').children[0].children; },
  };
}

function match(match_no, warning, extra = {}) {
  return {
    match_no,
    prediction: {william_missing_sp_shadow: {formal: false}, modules: {'冷门预警': warning}},
    result_verification: {status: 'VERIFIED'},
    settlement: {module_results: {'胜平负': {actual: '平'}}},
    ...extra,
  };
}

function visibleText(node) {
  return (node.textContent || '') + (node.children || []).map(visibleText).join('');
}

const watch = match('006', {
  status: 'WATCH', triggered: false, watch_direction: '主队不胜', missing: ['普通胜平负SP'],
});

test('WATCH-only days show amber observation cards without directions or formal stats', () => {
  const page = dashboard();
  page.render([watch]);
  assert.equal(page.text('section-title'), '正式预警 0 场 · 冷门观察 1 场');
  assert.match(page.text('fixture-explanation'), /不提供方向，也不计入正式预警命中率/);
  assert.equal(page.cards()[0].textContent, '暂无正式预警');
  assert.equal(page.cards().length, 2);
  const card = page.cards()[1];
  const badge = card.children[0].children[1];
  assert.equal(card.className, 'card cold-watch-card');
  assert.equal(badge.textContent, '冷门观察');
  assert.equal(badge.style.color, '#8a5c00');
  assert.doesNotMatch(visibleText(card), /主队不胜|风险方向|评测|赛前预测|普通胜平负SP/);
  assert.equal(page.text('hit-count'), '0/0');
  assert.equal(page.text('pending'), 0);
});

test('historical records count only formal model alerts and published manual warnings', () => {
  const page = dashboard();
  page.render([
    watch,
    match('001', {status: 'TRIGGERED', triggered: true, direction: '主队不胜'}),
    match('002', {status: 'NOT_TRIGGERED', triggered: false}, {
      manual_cold_warning: {status: 'MANUAL_REVIEW_WARNING', direction: '主队不败'},
    }),
  ]);
  assert.equal(page.text('section-title'), '正式预警 2 场 · 冷门观察 1 场');
  assert.deepEqual(page.cards().map(card => card.className), ['card', 'card', 'card cold-watch-card']);
  assert.match(visibleText(page.cards()[0]), /主队不胜/);
  assert.match(visibleText(page.cards()[1]), /主队不败/);
  assert.equal(page.text('hit-count'), '2/2');
  assert.equal(page.text('pending'), 0);
});

test('a manual warning overrides WATCH instead of showing duplicate cards', () => {
  const page = dashboard();
  page.render([{...watch, manual_cold_warning: {status: 'MANUAL_REVIEW_WARNING', direction: '主队不败'}}]);
  assert.equal(page.text('section-title'), '正式预警 1 场 · 冷门观察 0 场');
  assert.deepEqual(page.cards().map(card => card.className), ['card']);
  assert.match(visibleText(page.cards()[0]), /主队不败/);
  assert.equal(page.text('hit-count'), '1/1');
});

test('a draw-opposition formal alert remains visible after a decisive verified result', () => {
  const candidate = match('001', {status: 'TRIGGERED', triggered: true, direction: '分胜负'});
  candidate.result_verification = {status: 'VERIFIED'};
  candidate.settlement = {module_results: {'胜平负': {actual: '负'}}};
  const {build} = require('./build-cold-prospective.cjs');
  const at = '2026-12-06T04:30:00Z';
  candidate.kickoff = '2026-12-06 19:00';
  candidate.prediction.modules['胜平负'] = {top1: '平'};
  Object.assign(candidate.prediction.modules['冷门预警'], {
    model: 'HIGH_PRECISION_UPSET_V1_1',
    evaluated_at: at,
    channels: ['4822'],
    channel_evidence: {'4822': {predicted_at: at}},
  });
  Object.assign(candidate.settlement, {
    scope: '90min_regular_ft', ft: '0:1', verified_at: '2026-12-06T13:00:00Z',
    hits: {'让球Top1': true},
  });
  const report = build([{sale_day: '2026-12-06', matches: [candidate]}], at);
  assert.equal(report.current.stats['4822'].trueUpsets, 1);
  assert.equal(report.current.stats.A.alerts, 0);
});
