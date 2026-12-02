'use strict';

const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { main } = require('./publish-supabase-settlement.cjs');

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

async function publish(day, matches) {
  assert.match(day, /^20\d{2}-\d{2}-\d{2}$/);
  const numbers = matches.split(',');
  const onlyMatches = new Set(numbers);
  assert.ok(numbers.length >= 1 && numbers.length <= 8 && numbers.length === onlyMatches.size &&
    numbers.every(number => /^\d{3}$/.test(number)), 'Provide one to eight distinct fixture numbers');
  await confirmOutage(day);
  await main({
    saleDays: [day],
    onlyMatches,
    recoverPending: true,
    fetchResults: async () => Response.json({ mode: 'verified_staging_not_official', sale_day: day, results: [] }),
  });
}

module.exports = { confirmOutage };
if (require.main === module) publish(process.argv[2], process.argv[3]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});

