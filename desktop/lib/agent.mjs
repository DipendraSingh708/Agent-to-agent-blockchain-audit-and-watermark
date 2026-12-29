import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPeer, listen } from './peer.mjs';
import { checkReport, checkTerms, planFor, roles, waitForTimestamp } from './workflow.mjs';
import { generatePartyKeyPair, keccakHash, signJcsPayload, verifyJcsSignature } from './jcs-keccak.mjs';
import { createSignedOutcomeV2, verifyCrossSignedAcceptance } from './completeness-checker.mjs';

const name = process.argv[2];
assert.ok(roles.includes(name));
const { publicKeyPem, privateKeyPem } = generatePartyKeyPair(name);
const pending = new Map();
let peer, plan, registry, ports, server, observe;
let supplierPlanner, supplierPlanningConfig;

// A version-specific Supplier can supply a planner while reusing the signed workflow.
export function configureSupplierPlanner(planner) {
  assert.equal(name, 'Supplier');
  supplierPlanner = planner;
}

// The supervisor identifies each IPC sender by its child process, not a supplied role.
function review(kind, index, evidence) {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    process.send({ type: 'review', id, kind, index, evidence });
  });
}

function report(acceptance, result, occurredAt) {
  const { taskId, parentTaskId, caseOrChainId } = acceptance.payload;
  return createSignedOutcomeV2({
    taskId, parentTaskId, caseOrChainId, acceptanceHash: acceptance.acceptanceHash,
    outcomeType: 'completed', occurredAt, resultDetails: result,
    recordedBy: name, signerPrivateKeyPem: privateKeyPem,
  });
}

async function request(index) {
  const { terms, task } = plan[index];
  const provider = terms.providerId;
  const transcript = [];
  const { challenge } = await peer.call(provider, ports[provider], 'hello', {}, transcript);
  const payload = { ...terms, challenge, acceptedAt: new Date().toISOString() };
  const proposal = { payload, signature: signJcsPayload(payload, privateKeyPem) };
  const { acceptance, outcome, result } = await peer.call(provider, ports[provider], 'perform',
    { challenge, proposal, task, handshake: transcript[0] });
  assert.deepEqual(acceptance.payload, payload);
  assert.ok(verifyCrossSignedAcceptance(acceptance, registry).valid);
  checkReport(outcome, acceptance, provider, result, registry);
  // Commit the result in the receiver's store before issuing a receipt.
  // The independent service assigns its own time, never the provider's.
  if (observe) await review('store', index, { acceptance, outcome, result });
  const acknowledgment = report(acceptance, result, outcome.payload.occurredAt);
  assert.equal(acknowledgment.outcomeHash, outcome.outcomeHash);
  await review('acknowledge', index, { receipt: acknowledgment, result });
  return { result, outcomeHash: outcome.outcomeHash };
}

async function perform({ task, proposal, challenge, handshake }) {
  const index = roles.indexOf(name) - 1;
  const hop = plan[index];
  const requester = hop.terms.requesterId;
  const { payload, signature } = proposal;
  assert.equal(payload.challenge, challenge);
  assert.deepEqual(task, hop.task);
  await waitForTimestamp(payload.acceptedAt);
  checkTerms(payload, hop);
  assert.ok(verifyJcsSignature(payload, signature, registry.get(requester)));
  const acceptance = {
    payload, acceptanceHash: keccakHash(payload),
    signatures: { [requester]: signature, [name]: signJcsPayload(payload, privateKeyPem) },
  };
  await review('accept', index, { acceptance, handshake });
  let result;
  if (name === 'Carrier') {
    result = { shipping: 25 * task.quantity, region: task.region };
  } else {
    const { subtotal, delivery } = supplierPlanner
      ? await supplierPlanner({
        taskId: payload.taskId, config: supplierPlanningConfig,
        priceItems: () => 150 * task.quantity, requestShipping: () => request(1),
        record: trace => review('planning', index, { trace, signature: signJcsPayload(trace, privateKeyPem) }),
      })
      : { delivery: await request(1), subtotal: 150 * task.quantity };
    result = { total: subtotal + delivery.result.shipping,
      shipping: delivery.result.shipping, deliveryCommitment: delivery.outcomeHash };
  }
  const outcome = report(acceptance, result, new Date().toISOString());
  await review('outcome', index, { receipt: outcome, result });
  return { acceptance, outcome, result };
}

process.on('disconnect', () => {
  server?.close();
  process.exit(0);
});
process.on('message', async message => {
  try {
    if (message.type === 'reviewed') {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.ok) waiter.resolve();
      else waiter.reject(Error('Review rejected'));
    } else if (message.type === 'configure') {
      supplierPlanningConfig = message.planning;
      observe = message.observe === true;
      registry = new Map(message.keys);
      assert.equal(registry.get(name), publicKeyPem);
      plan = planFor(message.session, registry, message.deadlineAt, message.order);
      peer = createPeer({ name, privateKeyPem, registry, session: message.session });
      if (name !== 'Buyer') server = await listen(peer, roles[roles.indexOf(name) - 1], perform);
      process.send({ type: 'ready', port: server?.address().port });
    } else if (message.type === 'connect') {
      ports = message.ports;
      process.send({ type: 'connected' });
    } else if (message.type === 'start' && name === 'Buyer') {
      process.send({ type: 'done', ...await request(0) });
    }
  } catch (error) {
    process.send({ type: 'failed', error: error.message });
  }
});
process.send({ type: 'key', publicKeyPem });
