const fs = require('node:fs');
const path = require('node:path');

const VERSION = 'HIGH_PRECISION_UPSET_V1_1';
const CHANNELS = ['A', '4822', '5938'];
const MILESTONES = [10, 20, 30, 50, 100];
const SIDES = ['胜', '平', '负'];
const stamp = value => Date.parse(typeof value === 'string' && !/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)
  ? value.replace(' ', 'T') + '+08:00' : value);

function summarize(rows) {
  const denominator = rows.filter(row => row.trueUpset).length;
  const stats = {};
  for (const group of [...CHANNELS, 'union']) {
    const alerts = rows.filter(row => group === 'union' ? row.channels.length : row.channels.includes(group));
    const correct = alerts.filter(row => row.trueUpset);
    const rq = alerts.filter(row => typeof row.handicapHit === 'boolean');
    const hits = rq.filter(row => row.handicapHit).length;
    stats[group] = {
      alerts: alerts.length,
      trueUpsets: correct.length,
      falseAlerts: alerts.length - correct.length,
      precision: alerts.length ? correct.length / alerts.length : null,
      coverage: denominator ? correct.length / denominator : null,
      handicapTop1: {hits, settled: rq.length, rate: rq.length ? hits / rq.length : null},
      exclusive: group === 'union' ? null : alerts.filter(row => row.channels.length === 1).length,
      exclusiveTrueUpsets: group === 'union' ? null : correct.filter(row => row.channels.length === 1).length,
    };
  }
  const overlap = {};
  for (const row of rows.filter(row => row.channels.length > 1)) {
    const group = row.channels.join('+');
    overlap[group] = (overlap[group] || 0) + 1;
  }
  return {eligibleSettled: rows.length, trueUpsetDenominator: denominator, stats, overlap};
}

function build(snapshots, launchedAt) {
  const start = stamp(launchedAt);
  if (!Number.isFinite(start)) throw Error('Invalid v1.1 deployment timestamp');
  const rows = [];
  const seen = new Set();
  for (const snapshot of snapshots) {
    for (const match of snapshot.matches || []) {
      const modules = match.prediction?.modules || {};
      const published = modules['冷门预警'];
      const warning = published?.baseline_three || published;
      const top = modules['胜平负']?.top1;
      const kickoff = stamp(match.kickoff);
      const evaluation = stamp(warning?.evaluated_at);
      const fixture = snapshot.sale_day + '/' + match.match_no;
      if (seen.has(fixture) || warning?.model !== VERSION
          || !(evaluation >= start && evaluation < kickoff)
          || !SIDES.includes(top) || /PENDING|CONFLICT/.test(match.identity_status || '')
          || match.data_quality?.spf === false) continue;
      seen.add(fixture);
      const channels = CHANNELS.filter(channel => {
        const first = stamp(warning.channel_evidence?.[channel]?.predicted_at);
        return warning.channels?.includes(channel) && first >= start && first < kickoff;
      });
      const score = /^(\d+):(\d+)$/.exec(match.settlement?.ft || '');
      const verifiedAt = stamp(match.settlement?.verified_at);
      const settled = match.result_verification?.status === 'VERIFIED'
        && match.settlement?.scope === '90min_regular_ft' && verifiedAt > kickoff && score;
      const actual = settled ? SIDES[Math.sign(Number(score[2]) - Number(score[1])) + 1] : null;
      rows.push({fixture, channels, verifiedAt, settled: Boolean(settled), trueUpset: actual != null && actual !== top,
        handicapHit: match.settlement?.hits?.['让球Top1']});
    }
  }
  const settled = rows.filter(row => row.settled).sort((a, b) => a.verifiedAt - b.verifiedAt || a.fixture.localeCompare(b.fixture));
  const milestones = {};
  let alertCount = 0;
  for (const [index, row] of settled.entries()) {
    if (!row.channels.length) continue;
    if (MILESTONES.includes(++alertCount)) {
      milestones[alertCount] = {through: new Date(row.verifiedAt).toISOString(), ...summarize(settled.slice(0, index + 1))};
    }
  }
  return {version: VERSION, launchedAt, pendingFixtures: rows.length - settled.length,
    pendingAlerts: rows.filter(row => !row.settled && row.channels.length).length,
    current: summarize(settled), milestones};
}

function buildGroupE(snapshots, launchedAt) {
  const start = stamp(launchedAt);
  const counts = {eligibleSettled: 0, trueUpsets: 0, alerts: 0, hits: 0,
    falseRemoved: 0, trueRemoved: 0, baselineAlerts: 0, baselineHits: 0, pendingFixtures: 0};
  for (const snapshot of snapshots) {
    for (const match of snapshot.matches || []) {
      const warning = match.prediction?.modules?.['冷门预警'];
      const group = warning?.e_group;
      const kickoff = stamp(match.kickoff);
      const evaluation = stamp(warning?.evaluated_at);
      if (warning?.model !== 'E_GROUP_COLD_WARNING_V1_0' || group?.launched_at !== launchedAt
          || !(evaluation >= start && evaluation < kickoff) || !SIDES.includes(group.ordinary_top1)
          || /PENDING|CONFLICT/.test(match.identity_status || '')) continue;
      const score = /^(\d+):(\d+)$/.exec(match.settlement?.ft || '');
      if (!score || match.result_verification?.status !== 'VERIFIED'
          || match.settlement?.scope !== '90min_regular_ft'
          || !(stamp(match.settlement.verified_at) > kickoff)) {
        counts.pendingFixtures++;
        continue;
      }
      const actual = SIDES[Math.sign(Number(score[2]) - Number(score[1])) + 1];
      const upset = actual !== group.ordinary_top1;
      counts.eligibleSettled++;
      counts.trueUpsets += Number(upset);
      counts.alerts += Number(warning.triggered);
      counts.hits += Number(warning.triggered && upset);
      counts.falseRemoved += Number(group.candidate && group.veto && !upset);
      counts.trueRemoved += Number(group.candidate && group.veto && upset);
      counts.baselineAlerts += Number(warning.baseline_three.triggered);
      counts.baselineHits += Number(warning.baseline_three.triggered && upset);
    }
  }
  return {launchedAt, ...counts, accuracy: counts.alerts ? counts.hits / counts.alerts : null,
    coverage: counts.trueUpsets ? counts.hits / counts.trueUpsets : null};
}

if (require.main === module) {
  const archive = path.join(__dirname, '../data/engine4');
  const config = path.join(archive, 'cold-warning-v1-1.json');
  const settings = fs.existsSync(config) ? JSON.parse(fs.readFileSync(config)) : {};
  const {launchedAt, eGroupLaunchedAt} = settings;
  if (launchedAt) {
    const directory = path.join(archive, 'sales');
    const snapshots = fs.readdirSync(directory).filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .sort().map(name => JSON.parse(fs.readFileSync(path.join(directory, name))));
    const destination = path.join(archive, 'cold-prospective-v1-1.json');
    const pending = destination + '.' + process.pid + '.tmp';
    const report = build(snapshots, launchedAt);
    if (eGroupLaunchedAt) report.eGroup = buildGroupE(snapshots, eGroupLaunchedAt);
    fs.writeFileSync(pending, JSON.stringify(report) + '\n');
    fs.renameSync(pending, destination);
  }
}
module.exports = {build, buildGroupE};
