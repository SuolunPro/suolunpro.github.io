'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { main, validateResults } = require('./publish-supabase-settlement.cjs');

async function replay(receiptPath) {
  const { sale_day: day, results } = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
  const directory = path.join(__dirname, '../data/engine4');
  const archive = path.join(directory, 'sales', day + '.json');
  const latest = path.join(directory, 'latest.json');
  const frozen = JSON.parse(fs.readFileSync(archive, 'utf8'));
  assert.equal(frozen.sale_day, day);
  const verified = results.filter(row => row.status === 'VERIFIED' && row.independent_verified === true);
  assert.ok(verified.length, 'No independently verified fixtures');
  assert.equal(validateResults(day, frozen.matches, verified).size, 0, 'Verified identity or existing score conflict');

  // Remove the selected settlements in the disposable checkout to exercise the
  // normal publisher even when every selected fixture already has an official score.
  const selected = new Set(verified.map(row => row.match_no));
  const affected = [archive, latest].filter(file => JSON.parse(fs.readFileSync(file, 'utf8')).sale_day === day);
  const originals = affected.map(file => fs.readFileSync(file, 'utf8'));
  const protectedFields = doc => doc.matches.map(({ settlement, result_verification, ...match }) => match);
  try {
    affected.forEach((file, index) => {
      const doc = JSON.parse(originals[index]);
      assert.equal(validateResults(day, doc.matches, verified).size, 0, 'Saved score or fixture identity differs');
      for (const match of doc.matches) {
        if (selected.has(match.match_no)) {
          delete match.settlement;
          delete match.result_verification;
        }
      }
      fs.writeFileSync(file, JSON.stringify(doc));
    });

    const options = {
      saleDays: [day],
      source: 'github_fotmob_independent',
      fetchResults: async () => Response.json({ mode: 'verified_staging_not_official', sale_day: day, results: verified }),
    };
    await main(options);
    const output = process.env.SETTLEMENT_RECEIPT;
    const firstReceipt = output ? JSON.parse(fs.readFileSync(output, 'utf8')) : null;
    const first = affected.map(file => fs.readFileSync(file, 'utf8'));
    affected.forEach((file, index) => {
      const doc = JSON.parse(first[index]);
      const original = JSON.parse(originals[index]);
      assert.deepEqual(protectedFields(doc), protectedFields(original), 'Frozen fixtures were modified');
      for (const row of verified) {
        const actual = doc.matches.find(match => match.match_no === row.match_no)?.settlement;
        assert.equal(actual?.ft, row.ft);
        assert.equal(actual?.ht, row.ht);
        const previous = original.matches.find(match => match.match_no === row.match_no).settlement;
        for (const [name, entry] of Object.entries(previous?.module_results || {})) {
          assert.equal(actual.module_results[name]?.status, entry.status, name);
        }
      }
    });
    await main(options);
    affected.forEach((file, index) => assert.equal(fs.readFileSync(file, 'utf8'), first[index]));
    const evidence = {
      sale_day: day,
      requested: results.length,
      verified: verified.length,
      frozen_predictions_unchanged: true,
      idempotent: true,
    };
    if (output) {
      const repeatReceipt = JSON.parse(fs.readFileSync(output, 'utf8'));
      fs.writeFileSync(output, JSON.stringify({ ...evidence, first: firstReceipt, repeat: repeatReceipt }, null, 2) + '\n');
    }
    console.log(JSON.stringify(evidence));
  } finally {
    affected.forEach((file, index) => fs.writeFileSync(file, originals[index]));
  }
}

replay(process.argv[2]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
