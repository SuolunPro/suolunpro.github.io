const outcomes = ['胜', '平', '负'];
const names = {胜:'主胜', 平:'平局', 负:'客胜', 让胜:'让胜', 让平:'让平', 让负:'让负'};
const signed = number => (number > 0 ? '+' : '') + number.toFixed(2);
const validSp = row => Array.isArray(row) && row.length === 3 && row.every(value => Number.isFinite(value) && value > 1);
const direction = difference => difference > 0 ? '胜' : difference < 0 ? '负' : '平';

function leader(probabilities, keys) {
  if (!probabilities || keys.some(key => !Number.isFinite(probabilities[key]) || probabilities[key] < 0 || probabilities[key] > 1)) return null;
  const ranked = keys.slice().sort((a, b) => probabilities[b] - probabilities[a]);
  const gap = probabilities[ranked[0]] - probabilities[ranked[1]];
  return gap > 0 ? {key:ranked[0], gap} : null;
}

function macauLine(raw) {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?(?:\/[+-]?\d+(?:\.\d+)?)?)\s+(\d+(?:\.\d+)?)$/);
  return match && {home:Number(match[1]), line:match[2], away:Number(match[3])};
}

function kellySignal(match) {
  const exchange = match.bifa;
  const predicted = Date.parse(match.predicted_at);
  const odds = match.market?.william?.current?.split('/').map(Number);
  const average = exchange?.index_rows?.map(row => row?.avgProb);
  if (exchange?.prematch_verified !== true ||
      !(Date.parse(exchange.captured_at) <= predicted && Date.parse(match.market?.captured_at) <= predicted) ||
      !validSp(odds) || average?.length !== 3 ||
      !average.every(p => Number.isFinite(p) && p > 0 && p < 100)) return null;
  const values = odds.map((odd, index) => odd * average[index] / 100);
  const lowest = values.indexOf(Math.min(...values));
  return outcomes.map((key, index) => names[key] + ' ' + values[index].toFixed(3)).join('、') +
    (values.filter(value => value === values[lowest]).length === 1
      ? '。' + names[outcomes[lowest]] + '的凯利最低，' + (lowest===1 ? '平局应列入市场复核。' : '留意该方向和体彩SP首位是否一致。')
      : '。最低值并列。');
}

function prematchForm(match, intel) {
  const kickoff = Date.parse(String(match.kickoff || '').replace(' ', 'T') + '+08:00');
  if (!intel || intel.status !== 'collected' || intel.home !== match.home || intel.away !== match.away ||
      intel.kickoff !== match.kickoff || String(intel.source_id) !== String(match.source_id) ||
      !(Date.parse(intel.collected_at) < kickoff)) return null;
  return ['home', 'away'].flatMap(side => {
    const data = intel.form?.[side];
    if (!data) return [];
    const summarize = (sample, description) => {
      if (!Array.isArray(sample)) return '';
      const rows = [...new Map(sample.filter(row => row.match_id && Date.parse(row.utc_time) < kickoff &&
        [row.goals_for, row.goals_against].every(value => Number.isInteger(value) && value >= 0))
        .map(row => [row.match_id, row])).values()];
      if (rows.length < 3) return '';
      const mean = key => (rows.reduce((total, row) => total + row[key], 0) / rows.length).toFixed(1);
      return description + rows.length + '场场均进' + mean('goals_for') + '球、失' + mean('goals_against') + '球';
    };
    const parts = [summarize(data.recent_five, '近'), summarize(data.venue_five, side === 'home' ? '近主场' : '近客场')].filter(Boolean);
    return parts.length ? [match[side] + parts.join('，')] : [];
  }).join('。');
}

function handicapScenarios(scores, handicap) {
  if (!scores.length || !Number.isInteger(handicap)) return '';
  const groups = Object.fromEntries(['让胜','让平','让负'].map(key => [key, []]));
  for (const score of scores) groups['让'+direction(score.diff+handicap)].push(score.label);
  return Object.entries(groups).filter(([,values])=>values.length)
    .map(([key,values])=>key+' '+values.length+'/'+scores.length+'（'+values.join('、')+'）').join('，');
}

export function assessMatch(match, intel) {
  const modules = match.prediction?.status === 'PREDICTED' ? match.prediction.modules || {} : {};
  const warning = modules['冷门预警'];
  const manual = match.manual_cold_warning;
  const triggered = warning?.triggered === true && warning.status === 'TRIGGERED';
  const risk = [manual?.direction && [manual.direction, manual.focus].filter(Boolean).join(' · '),
    triggered && [warning.direction, warning.channels?.join('／')].filter(Boolean).join(' · ')].filter(Boolean);
  const sections = [];
  const reasons = triggered && Array.isArray(warning.evidence) ? warning.evidence.filter(item => typeof item === 'string') : [];
  if (manual || triggered) sections.push({title:'冷门风险优先', text:[...risk, ...reasons].join('。') || '正式冷门预警已触发。'});
  if (warning?.status === 'WATCH' && Array.isArray(warning.watch)) {
    const watch = [warning.watch_direction, ...warning.watch].filter(item => typeof item === 'string' && item);
    if (watch.length) sections.push({title:'冷门观察', text:watch.join('。')});
  }
  const form = prematchForm(match, intel);
  sections.push({title:'基本面', text:form ? form+'。（FotMob赛前完赛样本，包含各项赛事。）' : '缺少同场可核验的赛前攻防样本。'});
  sections.push({title:'伤停、阵容与战意', text:'当前情报未提供经核实的伤停名单、首发或战意证据。'});
  const model = leader(modules['胜平负']?.probabilities, outcomes);
  const market = validSp(match.spf) && leader(Object.fromEntries(outcomes.map((key, index) => [key, 1 / match.spf[index]])), outcomes);
  const score = modules['比分'];
  const scores = (score?.top4 || []).flatMap(value => {
    const pair = /^([0-9]+):([0-9]+)$/.exec(value);
    return pair ? [{label:value,diff:Number(pair[1]) - Number(pair[2]), total:Number(pair[1]) + Number(pair[2])}] : [];
  });
  const handicap = modules['让球'];
  const handicapKeys = ['让胜','让平','让负'];
  const handicapTop = leader(handicap?.probabilities, handicapKeys);
  const support = model && scores.filter(row => direction(row.diff) === model.key).length;
  const conflicts = [];
  if (model && market && market.key !== model.key) conflicts.push('胜平负模型首位与体彩SP首位不同');
  if (model && scores.length && support === 0) conflicts.push('比分候选均未支持胜平负首位');
  if (model || market) {
    const comparisons = [];
    if (model) comparisons.push('胜平负首位' + names[model.key] + '，领先第二位' + (model.gap * 100).toFixed(1) + '个百分点');
    if (market) comparisons.push('体彩SP首位' + names[market.key] + (model?.key === market.key ? '，两者同向' : ''));
    if (model && scores.length) comparisons.push('比分Top' + scores.length + '中有' + support + '项同向');
    sections.push({title:'胜平负与比分共识', text:comparisons.join('。') + '。'});
  }
  if (handicap?.top2?.length && Number.isFinite(handicap.handicap)) {
    const mapped = scores.filter(row => '让' + direction(row.diff + handicap.handicap) === handicapTop?.key).length;
    if (handicapTop && scores.length && mapped === 0) conflicts.push('比分候选换算后均未达到让球市场首位');
    sections.push({title:'让球与净胜球', text:'主队' + signed(handicap.handicap) + '球，正式方向' +
      handicap.top2.join('／') + '。' + (handicapTop && scores.length
        ? '比分候选按官方让球换算为' + handicapScenarios(scores,handicap.handicap) + '。' : '')});
  }
  const expected = modules['总进球']?.estimated_total_goals;
  if (scores.length || Number.isFinite(expected)) {
    const totals = scores.map(row => row.total);
    const exact = Number.isFinite(expected) ? '总进球模块的预期为' + expected.toFixed(2) + '球。' : '';
    sections.push({title:'进球走势', text:(scores.length ? '比分候选覆盖' + Math.min(...totals) + '至' + Math.max(...totals) + '球。' : '') + exact +
      (scores.length && Number.isFinite(expected) && (expected > Math.max(...totals) || expected < Math.min(...totals))
        ? '总进球预期落在比分候选范围之外，进球尺度存在分歧。' : '')});
  }
  const macau = match.market?.asia?.['澳门'];
  const initial = macauLine(macau?.initial);
  const current = macauLine(macau?.current);
  const marketDelta = match.pair_probability_change?.['让球']?.market_delta;
  const changes = handicapKeys.filter(key => Number.isFinite(marketDelta?.[key]));
  const kelly = kellySignal(match);
  sections.push({title:'市场解读 · 澳门、SP与凯利', text:[
    initial && current ? '澳门盘口原始档位 ' + initial.line + ' → ' + current.line +
      '，主队水位 ' + initial.home.toFixed(2) + ' → ' + current.home.toFixed(2) +
      '，客队水位 ' + initial.away.toFixed(2) + ' → ' + current.away.toFixed(2) +
      (initial.line === current.line ? (current.home < initial.home && current.away > initial.away
        ? '。同档主队降水、客队升水，报价向主队一侧移动。'
        : current.away < initial.away && current.home > initial.home
          ? '。同档客队降水、主队升水，报价向客队一侧移动。' : '。盘口档位持平，水位未出现一升一降。') : '。盘口换档，水位需按对应档位解读。') : '澳门初盘或即时盘缺少可比报价。',
    changes.length ? '相对上一快照，让球SP去水概率变化为' + changes.map(key => key + signed(marketDelta[key]) + '个百分点').join('、') + '。' : '缺少可比的让球SP市场变化记录。',
    kelly ? '凯利指数为' + kelly : '缺少可核验的赛前凯利输入。'
  ].join('')});
  if (conflicts.length) sections.push({title:'主要分歧', text:conflicts.join('。') + '。'});
  const missing = [!model && '胜平负首位', !handicap?.top2?.length && '正式让球方向', !scores.length && '比分候选',
    score?.xg_status === 'UNAVAILABLE' && '独立历史xG'].filter(Boolean);
  if (missing.length) sections.push({title:'数据限制', text:'本场缺少可用的' + missing.join('、') + '。'});
  const hotFails = [manual?.direction,triggered && warning?.direction].filter(Boolean)
    .flatMap(value=>value==='主队不胜'?['平局','客胜']:value==='主队不败'?['主胜','平局']:[]);
  const scenarios = handicapScenarios(scores,handicap?.handicap);
  const trend = hotFails.length ? '冷门风险落在'+[...new Set(hotFails)].join('／')+'。'+
    (model?'当前模型首位为'+names[model.key]+'。':'')+'先复核冷门触发证据。'
    : manual || triggered ? '优先复核冷门风险，暂缓采纳热门方向。'
    : warning?.status === 'WATCH' ? '存在冷门观察信号，保留赛前复核。'
    : conflicts.length ? '分歧在于'+conflicts.join('、')+'。'+(scenarios?'按官方让球，比分候选实际落在'+scenarios+'。':'暂缓定向。')
    : model && market && model.gap >= 0.03 ? '综合偏向' + names[model.key] + '，保留比分覆盖之外的赛果风险。'
    : model && model.gap < 0.03 ? '胜平负前两方向接近，暂缓定向。'
    : '交叉支持不足，暂缓给出综合倾向。';
  sections.push({title:'综合倾向', text:trend + (model && market && score?.source === 'SP'
    ? '比分使用SP输入，市场与比分同向只计为一组相关支持。' : '')});
  return sections;
}
