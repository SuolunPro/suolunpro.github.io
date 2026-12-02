const { existsSync, readFileSync, writeFileSync } = require('node:fs');

const fields = ['id', 'matchTypeValue', 'home', 'away', 'league', 'dayLabel', 'displayNo',
  'kickoff', 'state', 'statusText', 'scoreText', 'halfScoreText', 'homeScore', 'awayScore',
  'gameGroupName', 'overtimeInfo'];

const fixtureDate = row => String(row.dayLabel ?? '').replace(/\s/g, '').slice(0, 10);

function validFinished(row) {
  const score = /^(\d{1,2}):(\d{1,2}) \((\d{1,2}):(\d{1,2})\)$/.exec(row.scoreText ?? '');
  return row.state === 'finished' && row.statusText === '完' && score &&
    String(row.homeScore) === score[1] && String(row.awayScore) === score[2] &&
    row.halfScoreText === '半 ' + score[3] + ':' + score[4] &&
    Number(score[3]) <= Number(score[1]) && Number(score[4]) <= Number(score[2]);
}

function mergeFinished(previous, incoming, now = Date.now()) {
  const beijingDay = now + 8 * 3600000;
  const oldest = new Date(beijingDay - 6 * 86400000).toISOString().slice(0, 10);
  const today = new Date(beijingDay).toISOString().slice(0, 10);
  const recent = row => row && /^[1-9]\d*$/.test(String(row.id)) &&
    Number(row.matchTypeValue) === 0 && /^20\d{2}-\d{2}-\d{2}$/.test(fixtureDate(row)) &&
    fixtureDate(row) >= oldest && fixtureDate(row) <= today;
  const byId = new Map(previous.filter(row => recent(row) && validFinished(row))
    .map(row => [String(row.id), row]));
  const seen = new Map();
  for (const row of incoming.filter(recent)) {
    const id = String(row.id);
    seen.set(id, (seen.get(id) ?? 0) + 1);
  }
  const observed = new Date(Math.floor(now / 3600000) * 3600000).toISOString();
  for (const row of incoming.filter(recent)) {
    const id = String(row.id);
    const prior = byId.get(id);
    if (seen.get(id) !== 1) continue;
    const compact = Object.fromEntries(fields.map(field => [field, row[field]]));
    if (validFinished(row)) {
      if (prior && (prior.scoreText !== row.scoreText ||
          (prior.overtimeInfo && prior.overtimeInfo !== row.overtimeInfo) ||
          fixtureDate(prior) !== fixtureDate(row) ||
          ['kickoff', 'displayNo', 'home', 'away', 'league'].some(field => prior[field] !== row[field]))) {
        console.warn('::warning::Qiulaile mirror update conflicts with retained result for fixture ' + id);
        continue;
      }
      byId.set(id, compact);
    } else if (!prior && /^(推迟|延期)$/.test(row.statusText)) {
      byId.set(id, { ...compact, postponement_observed_at: observed });
    }
  }
  return [...byId.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

if (require.main === module) {
  const [incomingPath, mirrorPath] = process.argv.slice(2);
  const { matches: incoming } = JSON.parse(readFileSync(incomingPath, 'utf8'));
  if (!Array.isArray(incoming) || !incoming.length) throw Error('Qiulaile feed has no fixtures');
  const previous = existsSync(mirrorPath) ? JSON.parse(readFileSync(mirrorPath, 'utf8')).matches : [];
  if (!Array.isArray(previous)) throw Error('Invalid retained Qiulaile mirror');
  const matches = mergeFinished(previous, incoming);
  if (matches.length) writeFileSync(mirrorPath, JSON.stringify({ matches }) + '\n');
}

module.exports = { mergeFinished };
