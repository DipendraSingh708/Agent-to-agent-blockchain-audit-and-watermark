import { simulate, review } from './simulation.js?v=1.3';

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function inspectRun(run) {
  expect(run.count > 0 && run.sessions.length === run.count, 'The saved order count does not match.');
  expect(new Set(run.sessions.map(s => s.order.part)).size === run.count, 'The order list contains duplicates.');
  for (const s of run.sessions) {
    const plan = s.commitment;
    if (run.network === 'browser' && plan.status === 'SIGNED') {
      expect(/^[a-f0-9]{64}$/i.test(plan.digest), 'The signed plan is missing its digest.');
    } else {
      expect(plan.status === 'VERIFIED' && Number.isSafeInteger(plan.block) &&
        /^0x[a-f0-9]{64}$/i.test(plan.transactionHash), 'A plan is missing its blockchain reference.');
    }
    expect(s.actions.length === 2 && s.actions.includes('price-items') &&
      s.actions.includes('request-shipping'), 'Unexpected supplier actions.');
    expect(s.quote === s.order.quantity * 175 && s.chainStatus === 'CHAIN_COMPLETE', 'Unexpected order result.');
    expect(s.afterRevocation === 'BLOCK', 'The revoked permission remained active.');
    expect(s.deadlines.length === 2 && s.observations.length === 2, 'A handoff is missing.');
    for (const index of [0, 1]) {
      const d = s.deadlines[index], o = s.observations[index];
      expect(d.index === index && d.identified === index, 'The wrong handoff was identified.');
      expect(o.index === index && o.receiver === ['Buyer','Supplier'][index] &&
        o.status === 'ON_TIME' && Date.parse(o.storedAt) <= Date.parse(o.deadlineAt),
        'The recorded time does not match the receipt status.');
    }
  }
  expect(run.minimum === 16 && run.sweep.length === run.count + 1, 'Some recovery steps are missing.');
  expect(run.recovered === (run.sweep[0].id === run.expectedId), 'The reported recovery result does not match.');
  for (const [lost, point] of run.sweep.entries()) {
    expect(point.lost === lost && point.records === run.count - lost, 'Unexpected number of remaining plans.');
    expect(point.id === null
      ? ['insufficient', 'ambiguous'].includes(point.status)
      : point.records >= run.minimum && point.status === 'recovered' && point.id === run.expectedId,
    'A recovery step contradicts the supplier ID or minimum plan count.');
  }
}

async function evidence(data, progress) {
  const runs = Object.values(data.live);
  expect(runs.length > 0, 'No order summaries are available.');
  const log = ['Summary consistency only. No blockchain requests or historical signature checks.'];
  let orders = 0;
  for (const [i, run] of runs.entries()) {
    inspectRun(run);
    orders += run.count;
    log.push(run.network + ' · ' + run.count + (run.count === 1 ? ' order' : ' orders') + ' · ' + run.sweep.length + ' recovery settings');
    await progress(i + 1, runs.length, 'Checked prices, revoked permissions and receipt times for ' + orders + ' orders.');
  }
  return {title:'The saved records agree', text:orders + ' orders across ' + runs.length +
    ' runs passed the summary checks. Each receipt time, permission decision and recovery count was consistent.',
    log:log.join('\n')};
}

async function dashboard(data, progress) {
  // Report pairs are synthetic. The decision logic is the same as for a new browser order.
  const reports = [['Supplier','Buyer'],['Carrier','Supplier']].flatMap((signers, index) =>
    signers.map(signer => ({ index, signer, hash:'receipt-' + index })));
  const complete = review(reports, 100, 100);
  expect(complete.status === 'CHAIN_COMPLETE', 'The complete order was rejected.');
  await progress(1, 4, 'Both handoffs have matching reports.');
  const one = review(reports.filter((_, i) => i !== 3), 100, 100);
  expect(one.status === 'CHAIN_RECOVERED_SINGLE_PARTY', 'The one-sided record was not recovered.');
  await progress(2, 4, 'One shipping report was enough to recover the record.');
  for (const index of [0,1]) {
    const missing = reports.filter(r => r.index !== index);
    expect(review(missing, 100, 99).status === 'CHAIN_PENDING', 'The order was flagged before the deadline.');
    const result = review(missing, 100, 100);
    expect(result.status === 'CHAIN_UNRESOLVED_AT_DEADLINE' && result.index === index,
      'The missing handoff was not identified at the deadline.');
  }
  await progress(3, 4, 'With both reports missing, the reviewer located the affected handoff at the deadline.');
  const {delivery, times, bpi, external} = data;
  expect(times.length === delivery.packages && times.filter(t => t <= 48 * 3600).length === delivery.onTime &&
    delivery.late + delivery.onTime === times.length, 'Delivery totals do not match the 48-hour cutoff.');
  expect(Object.values(bpi.policyAwareBreakdown).reduce((a, b) => a+b, 0) === bpi.totalItems,
    'The purchase item totals do not match.');
  expect(external.rows.length === 96 && external.rows.every(row =>
    Number.isInteger(row.verifiedId) && row.verifiedId >= 0 && row.verifiedId <= external.trials),
    'Invalid recovery chart totals.');
  await progress(4, 4, 'The delivery, purchase and watermark totals match.');
  return {title:'All three examples gave the expected answer',
    text:'The browser confirmed a complete order, recovered a one-sided record and located missing reports. The dataset totals also agree.',
    log:[complete.status, one.status, 'CHAIN_PENDING → CHAIN_UNRESOLVED_AT_DEADLINE · both handoffs',
      times.length + ' deliveries · ' + bpi.totalItems + ' purchase items · ' + external.rows.length + ' recovery conditions'].join('\n')};
}

async function regression(data, progress) {
  const orders = data.live.ganache.sessions.map(s => s.order);
  const log = ['Browser tests only. The desktop Node.js suite runs separately.'];
  for (const sample of [orders.slice(1), [{...orders[0], quantity:0}, ...orders.slice(1)]]) {
    let rejected = false;
    try { await simulate(sample); } catch (error) {
      if (!/Choose 24 orders|Invalid purchase order/.test(error.message)) throw error;
      rejected = true;
    }
    expect(rejected, 'The browser accepted an invalid order batch.');
  }
  log.push('Rejected a short batch and an order with zero quantity.');
  await progress(1, 4, log.at(-1));
  const run = await simulate(orders);
  inspectRun(run);
  log.push('Verified new signatures for 24 simulated orders and checked their receipt times and revoked permissions.');
  await progress(2, 4, log.at(-1));
  expect(run.sessions.every(s => s.deadlines.every(d => d.single === 'CHAIN_RECOVERED_SINGLE_PARTY' &&
    d.before === 'CHAIN_PENDING' && d.missing === 'CHAIN_UNRESOLVED_AT_DEADLINE')),
    'An omitted report produced the wrong decision.');
  log.push('Checked missing reports on 48 handoffs, including the moment the deadline expired.');
  await progress(3, 4, log.at(-1));
  expect(run.sweep.every(p => (p.records >= run.minimum && p.candidates === 1)
    ? p.id === run.expectedId : p.id === null), 'The supplier ID was returned without enough evidence.');
  log.push('Checked all 25 loss settings. An ID requires at least 16 plans and a unique match.');
  await progress(4, 4, log.at(-1));
  return {title:'Browser tests passed', text:'A fresh signed simulation passed the checks for invalid inputs, permissions, missing reports and supplier identification.', log:log.join('\n')};
}

async function verify(data, progress) {
  // cases.json combines the three desktop/baselines/*-cases.json tables.
  // Array position identifies the same anonymous example across all seeds.
  const response = await fetch(new URL('./cases.json', import.meta.url));
  expect(response.ok, 'The anonymous benchmark examples could not be loaded.');
  const cases = await response.json();
  const totals = {delivery:1128, p2p:927, om:1128};
  const scores = ['local','receipts','full'].map(id => ({ id, tp:0, fp:0, tn:0, fn:0 }));
  const log = [];
  let steps = 0, checked = 0;
  for (const [name, total] of Object.entries(totals)) {
    const {patterns, seeds} = cases[name];
    const splits = [];
    for (const seed of [101,202,303]) {
      const rows = seeds[seed];
      expect(rows.length === total, 'Unexpected benchmark sample size.');
      for (const [id, index] of rows.entries()) {
        const row = patterns[index];
        expect(row && (seed === 101 || row.split === splits[id]), 'The benchmark split changed across seeds.');
        splits[id] = row.split;
        const {predictions, expected, expectedHop, scenario, problem} = row;
        expect(predictions.full.classification === expected && predictions.full.brokenAtHop === expectedHop &&
          predictions.full.detectedProblem === problem, 'An audit decision differs from its expected outcome.');
        // The desktop ROC chart excludes the order-management examples.
        if (name === 'om') continue;
        expect(predictions.local.detectedProblem === (scenario === 'LOCAL_CONTRADICTION') &&
          predictions.receipts.detectedProblem === ['LOCAL_CONTRADICTION','CONFLICTING_OUTCOMES'].includes(scenario),
          'A baseline decision differs from its expected outcome.');
        for (const score of scores) {
          const detected = predictions[score.id].detectedProblem;
          score[problem ? detected ? 'tp' : 'fn' : detected ? 'fp' : 'tn']++;
        }
      }
      checked += rows.length;
      log.push(name + ' · seed ' + seed + ' · ' + rows.length + ' recorded decisions checked');
      await progress(++steps, 9, 'Compared ' + checked.toLocaleString('en-US') + ' decisions with their expected outcomes.');
    }
  }
  for (const {id,tp,fp,tn,fn} of scores) {
    const accuracy = (tp + tn) / (tp + tn + fp + fn);
    const auc = (1 + tp / (tp + fn) - fp / (fp + tn)) / 2;
    const expected = data.methods.find(m => m.id === id);
    expect(expected && expected.tp === tp && expected.fp === fp && expected.tn === tn && expected.fn === fn &&
      Math.abs(expected.accuracy - accuracy) < 1e-10 && Math.abs(expected.auc - auc) < 1e-10,
      'The calculated benchmark metrics differ from the chart.');
    log.push(id + ' · accuracy ' + (100 * accuracy).toFixed(2) + '% · AUC ' + auc.toFixed(3));
  }
  return {title:'The earlier results still match', text:checked.toLocaleString('en-US') +
    ' recorded decisions matched across three seeds. The 6,165 delivery and procurement examples reproduced the chart metrics.', log:log.join('\n')};
}

export async function runCheck(id, data, progress = async () => {}) {
  switch (id) {
    case 'features-check': return evidence(data, progress);
    case 'dashboard': return dashboard(data, progress);
    case 'regression': return regression(data, progress);
    case 'verify': return verify(data, progress);
    default: throw new Error('Unknown browser check.');
  }
}
