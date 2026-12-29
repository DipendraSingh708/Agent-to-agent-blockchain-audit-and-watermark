import { startGatewayServer } from '../lib/gateway-server.mjs';
import { assignment, score } from '../lib/benchmark.mjs';
import { evaluateLocalLogs } from '../lib/baselines-v2.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePartyKeyPair } from '../lib/jcs-keccak.mjs';
import {
  createPolicyRule, createCrossSignedAcceptance, createSignedOutcomeV2, evaluateMultiHopChain,
} from '../lib/completeness-checker.mjs';
import { evaluateScA2aWithReceiptsOnly } from '../lib/baselines-v2.mjs';

const a = generatePartyKeyPair('A');
const b = generatePartyKeyPair('B');
const keyRegistry = new Map([['A', a.publicKeyPem], ['B', b.publicKeyPem]]);
const acceptedAt = '2026-01-01T00:00:00Z';
const deadlineAt = '2026-01-02T00:00:00Z';
const late = '2026-01-02T00:00:01Z';
const { rule: policyRule } = createPolicyRule({});

function fixture(taskId = 'root', parentTaskId = null) {
  const ids = { taskId, parentTaskId, caseOrChainId: 'C' };
  const acc = createCrossSignedAcceptance({
    ...ids, grantId: 'grant', policyRule, acceptedAt, deadlineAt,
    requesterId: 'A', providerId: 'B',
    requesterPrivateKeyPem: a.privateKeyPem, providerPrivateKeyPem: b.privateKeyPem,
  });
  const outcome = (overrides = {}) => createSignedOutcomeV2({
    ...ids, acceptanceHash: acc.acceptanceHash, outcomeType: 'completed', occurredAt: acceptedAt,
    recordedBy: 'A', signerPrivateKeyPem: a.privateKeyPem, ...overrides,
  });
  const hop = { policyRule, acceptanceReceipts: [acc], outcomeReceipts: [] };
  return { acc, outcome, hop };
}

async function status(hops, options = {}) {
  return (await evaluateMultiHopChain({
    hops, chainId: 'C', evaluationTime: deadlineAt, keyRegistry, ...options,
  })).chainStatus;
}

test('an empty chain is invalid and pending is preserved up to the deadline', async () => {
  const { hop } = fixture();
  assert.equal(await status([]), 'CHAIN_INVALID_EVIDENCE');
  assert.equal(await status([hop], { evaluationTime: acceptedAt }), 'CHAIN_PENDING');
  assert.equal(await status([hop]), 'CHAIN_UNRESOLVED_AT_DEADLINE');
  assert.equal(await status([hop], { evaluationTime: late }), 'CHAIN_UNRESOLVED_AT_DEADLINE');
  assert.equal(await status([hop], { evaluationTime: 'bad' }), 'CHAIN_INVALID_EVIDENCE');
});

test('use verified chain identity, actual parent, and trusted task inventory', async () => {
  const { hop, outcome } = fixture();
  hop.outcomeReceipts = [outcome()];
  assert.equal(await status([hop], { chainId: 'other' }), 'CHAIN_INVALID_EVIDENCE');
  assert.equal(await status([hop], { expectedTaskIds: ['root','child'] }), 'CHAIN_INVALID_EVIDENCE');
  const child = fixture('child', 'wrong').hop;
  child.expectedParentTaskId = 'wrong';
  assert.equal(await status([hop, child]), 'CHAIN_INVALID_EVIDENCE');
  assert.equal(await status([hop, fixture('child','root').hop], { evaluationTime: acceptedAt }), 'CHAIN_PENDING');
});

test('reject mismatched signed contexts and recompute receipt hashes', async () => {
  const { hop, outcome, acc } = fixture();
  for (const changes of [{ caseOrChainId: 'other' }, { parentTaskId: 'wrong' }, { acceptanceHash: '0x' + '12'.repeat(32) }]) {
    assert.equal(await status([{ ...hop, outcomeReceipts: [outcome(changes)] }]), 'CHAIN_INVALID_EVIDENCE');
  }
  hop.outcomeReceipts = [{ ...outcome(), outcomeHash: 'bad' }];
  assert.equal(await status([hop]), 'CHAIN_INVALID_EVIDENCE');
  hop.outcomeReceipts = [];
  acc.acceptanceHash = 'bad';
  assert.equal(await status([hop]), 'CHAIN_INVALID_EVIDENCE');
});

test('reviewer times override submitted metadata and duplicate reports count once', async () => {
  const { hop, outcome } = fixture();
  const r = outcome({ receivedByReviewerAt: deadlineAt });
  hop.outcomeReceipts = [r, r];
  assert.equal(await status([hop]), 'CHAIN_RECOVERED_SINGLE_PARTY');
  const reviewerTimes = new Map([[r.signature, late]]);
  assert.equal(await status([hop], { reviewerTimes }), 'CHAIN_UNRESOLVED_AT_DEADLINE');
  assert.equal(await status([hop], { reviewerTimes, evaluationTime: late }), 'CHAIN_CONFIRMED_LATE');
});

test('receipt-only control compares outcomes within each task', () => {
  const first = fixture(), second = fixture('child', 'root');
  const outcomeReceipts = [first.outcome(), second.outcome()];
  const run = () => evaluateScA2aWithReceiptsOnly({ outcomeReceipts, keyRegistry, evaluationTime: deadlineAt });
  assert.equal(run().detectedProblem, false);
  outcomeReceipts.push(first.outcome({ outcomeType: 'failed' }));
  assert.equal(run().detectedProblem, true);
});

test('local control recognizes a local contradiction and scoring counts all four outcomes', () => {
  assert.ok(evaluateLocalLogs({ localLogsPerHop: [[{ outcomeHash: 'a' }, { outcomeHash: 'b' }]] }).detectedProblem);
  const cases = [true,false].flatMap(problem => [true,false].map(detectedProblem =>
    ({ problem, predictions: { full: { detectedProblem } } })));
  assert.deepEqual(score(cases, ['full']).full, { tp: 1, fn: 1, fp: 1, tn: 1 });
  const options = [1, 2, 3];
  const ids = ['a','b','c'];
  const assign = id => assignment(id, options);
  assert.deepEqual(ids.map(assign), ids.slice().reverse().map(assign).reverse());
});

test('HTTP audit uses reviewer inventory and times, ignores client clock and survives bad JSON', async t => {
  const { hop, outcome } = fixture();
  const r = outcome();
  hop.outcomeReceipts = [r];
  const taskInventory = new Map([['C', ['root']]]);
  const reviewerTimes = new Map([[r.signature, late]]);
  const server = await startGatewayServer({ port: 0, gateway: {}, keyRegistry, taskInventory, reviewerTimes });
  t.after(() => server.close());
  const post = body => fetch('http://127.0.0.1:' + server.address().port + '/audit/evaluate-chain',
    { method: 'POST', body });
  assert.equal((await post('{')).status, 400);
  const body = JSON.stringify({ chainId: 'C', hops: [hop], evaluationTime: acceptedAt });
  assert.equal((await (await post(body)).json()).chainStatus, 'CHAIN_CONFIRMED_LATE');
  taskInventory.set('C', ['root', 'child']);
  assert.equal((await (await post(body)).json()).chainStatus, 'CHAIN_INVALID_EVIDENCE');
});
