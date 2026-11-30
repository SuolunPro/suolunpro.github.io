'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { main, validateResults } = require('./publish-supabase-settlement.cjs');

const staging = 'https://zssourkgabcxibggwhqm.supabase.co/functions/v1/ninety-public-settlement-staging-v1';

async function confirmOutage(day, request = fetch, wait = delay) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await wait(10000);
    const response = await request(staging + '?sale_day=' + day, { signal: AbortSignal.timeout(8000) });
    const reason = response.status === 402 ? await response.text() : '';
    const quotaRestricted = response.status === 402 && /exceed_egress_quota|service for this project is restricted/i.test(reason);
    const unavailable = [502, 503, 504].includes(response.status);
    assert.ok(quotaRestricted || unavailable, 'Primary outage not confirmed (HTTP ' + response.status + ')');
  }
}

async function publish(file) {
  const { sale_day: day, results } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
  const verified = results.filter(row => row.status === 'VERIFIED' && row.independent_verified === true)
    .map(row => ({...row, source: 'github_fotmob_independent'}));
  assert.ok(verified.length, 'No independently verified fixtures');
  const data = path.join(__dirname, '../data/engine4');
  const archive = JSON.parse(fs.readFileSync(path.join(data, 'sales', day + '.json'), 'utf8'));
  const latest = JSON.parse(fs.readFileSync(path.join(data, 'latest.json'), 'utf8'));
  for (const doc of [archive, latest].filter(doc => doc.sale_day === day)) {
    assert.equal(validateResults(day, doc.matches, verified).size, 0, 'Fixture identity or existing score conflict');
  }
  await confirmOutage(day);
  await main({
    saleDays: [day],
    source: 'github_fotmob_independent',
    fetchResults: async () => Response.json({ mode: 'verified_staging_not_official', sale_day: day, results: verified }),
  });
}

module.exports = { confirmOutage };
if (require.main === module) publish(process.argv[2]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
