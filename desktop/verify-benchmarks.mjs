import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { replay } from './lib/replay.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').trim();
const readJson = path => JSON.parse(read(path));
const stableSplits = new Map();

function check(name, report, total) {
  const rows = replay(name, report.seed);
  assert.equal(rows.length, total);
  assert.equal(new Set(rows.map(r => r.id)).size, total);
  const hops = [0, 0, 0];
  for (const r of rows) {
    const key = name + '/' + r.id;
    if (stableSplits.has(key)) assert.equal(r.split, stableSplits.get(key));
    stableSplits.set(key, r.split);
    assert.equal(r.predictions.full.classification, r.expected, r.id);
    assert.equal(r.predictions.full.brokenAtHop, r.expectedHop, r.id);
    assert.equal(r.predictions.full.detectedProblem, r.problem, r.id);
    if (r.problem && r.expectedHop != null) hops[r.expectedHop]++;
    if (r.predictions.local) {
      assert.equal(r.predictions.local.detectedProblem, r.scenario === 'LOCAL_CONTRADICTION', r.id);
      assert.equal(r.predictions.receipts.detectedProblem,
        ['LOCAL_CONTRADICTION', 'CONFLICTING_OUTCOMES'].includes(r.scenario), r.id);
    }
  }
  if (report.hopDetections) assert.deepEqual(report.hopDetections, hops);
  for (const [subset, models] of Object.entries(report.confusion)) {
    const selected = rows.filter(r => {
      if (subset === 'all') return true;
      if (subset === 'simulated') return r.scenario !== 'SOURCE_DELAY';
      if (subset === 'sourceDelay') return r.scenario === 'SOURCE_DELAY';
      return r.split === subset;
    });
    for (const [model, counts] of Object.entries(models)) {
      const count = (label, prediction) => selected.filter(r =>
        r.problem === label && r.predictions[model].detectedProblem === prediction).length;
      assert.deepEqual(counts, {
        tp: count(true,true), fn: count(true,false), fp: count(false,true), tn: count(false,false),
      });
    }
  }
  const { local, receipts, full } = report.confusion.all;
  console.log(report.seed, name, total, 'detected', local?.tp ?? '-', receipts?.tp ?? '-', full.tp,
    'problems', full.tp + full.fn, 'holdout', report.confusion.holdout.full);
}

for (const seed of ['101','202','303']) {
  const delivery = readJson('./baselines/delivery-evaluation-' + seed + '.json');
  const multi = readJson('./baselines/orders-evaluation-' + seed + '.json');
  const p2p = multi.p2pMultiHopEvaluation;
  assert.equal(p2p.totalChains + p2p.excludedIncomplete, p2p.sourceChains);
  check('delivery', delivery, 1128);
  check('p2p', p2p, 927);
  check('om', multi.orderManagementMultiHopEvaluation, 1128);
  const bpi = multi.bpi2019FullStreamingEvaluation;
  assert.equal(bpi.falsePositives, null);
  assert.equal(bpi.falseNegatives, null);
  assert.equal(bpi.waivedAndReversedOrDeleted, 17);
  assert.equal(bpi.naiveMissing, 17255);
  assert.equal(Object.values(bpi.policyAwareBreakdown).reduce((a,b)=>a+b,0), 251734);
}
