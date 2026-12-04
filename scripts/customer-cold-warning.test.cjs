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
      createDocumentFragment: node,
      addEventListener() {},
    },
    window: {addEventListener() {}},
    fetch: async () => ({ok: false}),
    setInterval() {},
  });
  vm.runInContext(script, context);
  // Stub only the generic fixture header. The module list, cards and statistics use production code.
  vm.runInContext('fixture = () => {}; active = "冷门预警";', context);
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

const watch = match('006', {
  status: 'WATCH', triggered: false, watch_direction: '主队不胜', missing: ['普通胜平负SP'],
});

test('WATCH-only sales days render zero formal alerts and an empty message', () => {
  const page = dashboard();
  page.render([watch]);
  assert.equal(page.text('section-title'), '冷门预警赛事 · 0场');
  assert.equal(page.cards()[0].textContent, '暂无冷门预警');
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
  assert.equal(page.text('section-title'), '冷门预警赛事 · 2场');
  assert.equal(page.cards().length, 2);
  assert.equal(page.text('hit-count'), '2/2');
  assert.equal(page.text('pending'), 0);
});
