import assert from 'node:assert/strict';
import { ScA2aGateway } from './gateway.mjs';
import { buildMerkleTree, hashEvidenceEvent, idToBytes32, keccakHash, verifyJcsSignature } from './jcs-keccak.mjs';
import { verifyHandshake } from './peer.mjs';
import {
  anchorAcceptanceOnChain, anchorOutcomeOnChain, evaluateMultiHopChain, verifyCrossSignedAcceptance,
} from './completeness-checker.mjs';
import { checkReport, checkTerms, planFor, policyRule, waitForTimestamp } from './workflow.mjs';

export async function createReviewer(env, header, save) {
  const registry = new Map(header.keys);
  const plan = planFor(header.session, registry, header.deadlineAt, header.order);
  const { owner, supplier, carrier } = env.signers;
  const wallets = { Buyer: owner, Supplier: supplier, Carrier: carrier };
  const { auditContract, grantContract } = env.contracts;
  const gateway = new ScA2aGateway({ ...env.contracts, signer: owner, freshnessMode: 'sync' });
  const grants = [];
  const accepted = [];
  const reports = [];
  const transactions = [];
  function record(action, tx) {
    assert.equal(tx.status, 1);
    const entry = { action, hash: tx.hash, from: tx.from, block: tx.blockNumber };
    transactions.push(entry);
    save({ type: 'transaction', ...entry });
  }
  for (const [name, contract] of Object.entries(env.contracts)) {
    record('deploy ' + name, await contract.deploymentTransaction().wait());
  }

  for (const [i, { task, terms }] of plan.entries()) {
    const capabilityId = i ? 'ship' : 'quote';
    const inputSchema = { required: Object.keys(task), properties: Object.fromEntries(
      Object.entries(task).map(([key, value]) => [key, { type: typeof value }])) };
    const outputSchema = i ?
      { required: ['shipping', 'region'], properties: { shipping: { type: 'number' }, region: { type: 'string' } } } :
      { required: ['shipping', 'total', 'deliveryCommitment'], properties: {
        shipping: { type: 'number' }, total: { type: 'number' }, deliveryCommitment: { type: 'string' } } };
    const runtimeManifest = { tools: {} };
    const policyManifest = { inputSchema, outputSchema, allowedInputFields: Object.keys(task),
      toolScopeManifest: runtimeManifest, delegationBudget: 1 - i, revocationMode: 'sync' };
    const agentCard = { name: terms.providerId, publicKey: registry.get(terms.providerId) };
    record('register ' + capabilityId, (await gateway.registerCapability({
      agentId: terms.providerId, capabilityId, agentCard, capabilityManifest: { capabilityId },
      inputSchema, outputSchema, runtimeManifest, toolScopeManifest: runtimeManifest,
    })).receipt);
    const issued = await gateway.issueSessionGrant({
      grantId: terms.grantId, requesterAgentId: terms.requesterId, providerAgentId: terms.providerId,
      task, capabilityId, runtimeManifest, policyManifest, remainingDelegationDepth: 1 - i,
      parentGrantId: i ? grants[0].grantId : null, expiresAtSec: Date.parse(terms.deadlineAt) / 1000,
    });
    record('grant ' + capabilityId, issued.receipt);
    grants.push(issued.grant);
    const stored = await grantContract.getGrant(idToBytes32(terms.grantId));
    assert.equal(stored.taskHash, terms.taskHash);
    assert.equal(stored.requesterAgentId, idToBytes32(terms.requesterId));
    assert.equal(stored.providerAgentId, idToBytes32(terms.providerId));
    const capability = await env.contracts.registry.getCapability(idToBytes32(terms.providerId), idToBytes32(capabilityId));
    assert.equal(capability.agentCardHash, keccakHash(agentCard));
  }

  async function enforce(i, eventType, payload) {
    const result = await gateway.enforceEvent({ grantId: grants[i].grantId, eventType, payload,
      delegationPath: eventType === 'delegation' ? grants : null });
    assert.equal(result.decision, 'ALLOW', result.reason);
  }

  // Each hop must close in reverse order. Reserve transitions across blockchain awaits.
  const sequence = ['accept:0','accept:1','outcome:1','acknowledge:1','outcome:0','acknowledge:0'];
  let cursor = 0;
  let busy = false;
  async function review(sender, { index, kind, evidence }) {
    assert.ok(!busy && Number.isInteger(index) && sequence[cursor] === kind + ':' + index);
    busy = true;
    const { task, terms } = plan[index];
    assert.equal(sender, kind === 'acknowledge' ? terms.requesterId : terms.providerId);
    await waitForTimestamp(kind === 'accept' ? evidence.acceptance.payload.acceptedAt : evidence.receipt.payload.occurredAt);
    const receivedAt = new Date().toISOString();
    assert.ok(Date.parse(receivedAt) <= Date.parse(terms.deadlineAt));
    if (kind === 'accept') {
      const { acceptance, handshake } = evidence;
      assert.equal(verifyHandshake(handshake, terms, registry, receivedAt), acceptance.payload.challenge);
      checkTerms(acceptance.payload, plan[index]);
      assert.ok(verifyCrossSignedAcceptance(acceptance, registry).valid);
      if (index) await enforce(0, 'delegation', { child: terms.grantId });
      await enforce(index, 'input', task);
      accepted[index] = acceptance;
      save({ type: kind, index, sender, receivedAt, acceptance, handshake });
      record(kind + ' ' + index, await anchorAcceptanceOnChain(auditContract, owner, acceptance,
        await Promise.all([wallets[terms.requesterId].getAddress(), wallets[terms.providerId].getAddress()])));
    } else {
      const { receipt, result } = evidence;
      checkReport(receipt, accepted[index], sender, result, registry);
      if (!index) {
        assert.equal(result.deliveryCommitment, reports[1].receipt.outcomeHash);
        assert.equal(result.shipping, reports[1].result.shipping);
      }
      if (kind === 'outcome') {
        await enforce(index, 'artifact', result);
        reports[index] = { receipt, result };
      } else {
        assert.equal(receipt.outcomeHash, reports[index].receipt.outcomeHash);
        assert.ok(await grantContract.isGrantActive(idToBytes32(terms.grantId)));
      }
      save({ type: kind, index, sender, receivedAt, receipt, result });
      record(kind + ' ' + index, await anchorOutcomeOnChain(auditContract, wallets[sender], receipt));
      if (kind === 'acknowledge') {
        const batch = await gateway.anchorAuditBatch({
          anchorId: terms.taskId + '/events', sessionId: header.session, grantId: terms.grantId, task,
        });
        record('audit root ' + index, batch.receipt);
        assert.equal((await auditContract.getAnchor(batch.anchorIdB32)).auditRoot, batch.auditRoot);
        save({ type: 'events', index, root: batch.auditRoot, entries: gateway.evidenceLogs.get(terms.grantId) });
      }
    }
    cursor++;
    busy = false;
  }

  // The Supplier can commit its signed plan once, after shipping and before
  // its purchase outcome. The grant issuer records only the trace digest.
  let planningCommitted = false;
  async function anchorPlanning(entry) {
    assert.ok(!busy && !planningCommitted && sequence[cursor] === 'outcome:0',
      'Expected one planning commitment before purchase outcome');
    assert.ok(entry.type === 'planning' && entry.index === 0 && entry.sender === 'Supplier');
    const { terms } = plan[0];
    assert.equal(entry.trace?.taskId, terms.taskId);
    assert.ok(verifyJcsSignature(entry.trace, entry.signature, registry.get(terms.providerId)),
      'Invalid planning signature');
    busy = true;
    try {
      const anchorId = idToBytes32(terms.taskId + '/planning/v1');
      const grantId = idToBytes32(terms.grantId);
      const sessionIdHash = keccakHash(header.session);
      const taskHash = terms.taskHash;
      const auditRoot = keccakHash(entry.trace);
      assert.ok(await grantContract.isGrantActive(grantId), 'Inactive purchase grant');
      const tx = await auditContract.connect(owner).anchorPlanningRoot(
        anchorId, grantId, sessionIdHash, taskHash, auditRoot);
      const receipt = await tx.wait();
      record('planning root 0', receipt);
      const stored = await auditContract.getAnchor(anchorId);
      const expected = { anchorId, grantId, sessionIdHash, taskHash, auditRoot };
      for (const [field, value] of Object.entries(expected)) assert.equal(stored[field], value);
      assert.equal(stored.anchoredBy, await owner.getAddress());
      planningCommitted = true;
      return { type: 'planning-anchor', index: 0, ...expected,
        transactionHash: receipt.hash, block: receipt.blockNumber };
    } finally {
      busy = false;
    }
  }

  async function closeGrants() {
    assert.equal(cursor, sequence.length);
    record('revoke', await gateway.revokeGrant(grants[0].grantId));
    assert.equal(await grantContract.isGrantActive(grants[1].grantIdB32), false);
    const after = await gateway.enforceEvent({ grantId: grants[1].grantId, eventType: 'input', payload: plan[1].task });
    assert.equal(after.decision, 'BLOCK');
    return transactions;
  }
  return { review, closeGrants, anchorPlanning };
}

// Rebuild the expected task inventory from the reviewer's original plan, even if a submission is missing.
export async function auditJournal(entries, auditContract = null, evaluationTime = new Date().toISOString()) {
  const [header] = entries;
  assert.equal(header.type, 'inventory');
  const keyRegistry = new Map(header.keys);
  assert.equal(new Set(keyRegistry.values()).size, 3);
  const plan = planFor(header.session, keyRegistry, header.deadlineAt, header.order);
  const reviewerTimes = new Map();
  const hops = plan.map(({ terms }) => ({
    hopName: terms.requesterId + ' -> ' + terms.providerId,
    policyRule, acceptanceReceipts: [], outcomeReceipts: [],
  }));
  const invalid = (index, reason) => ({
    chainId: header.session, chainStatus: 'CHAIN_INVALID_EVIDENCE',
    brokenAtHop: index, brokenHopName: hops[index]?.hopName ?? null, hopResults: [], reason,
  });
  const batches = new Map();
  for (const entry of entries) {
    const { type, index, acceptance, receipt, sender, result, receivedAt } = entry;
    if (['accept', 'events', 'outcome', 'acknowledge'].includes(type) &&
        (!Number.isInteger(index) || !plan[index])) return invalid(null, 'Unexpected hop index');
    if (type === 'accept') {
      assert.equal(sender, plan[index].terms.providerId);
      assert.equal(hops[index].acceptanceReceipts.length, 0);
      if (typeof receivedAt !== 'string' || !(Date.parse(acceptance?.payload?.acceptedAt) <= Date.parse(receivedAt))) {
        return invalid(index, 'Missing or invalid acceptance review time');
      }
      checkTerms(acceptance.payload, plan[index]);
      assert.equal(verifyHandshake(entry.handshake, plan[index].terms, keyRegistry, receivedAt), acceptance.payload.challenge);
      hops[index].acceptanceReceipts.push(acceptance);
    }
    if (type === 'events') {
      if (batches.has(index)) return invalid(index, 'Duplicate event batch');
      const { grantId, taskId, taskHash } = plan[index].terms;
      const grantIdBytes32 = idToBytes32(grantId);
      const expected = index ? ['input', 'artifact'] : ['input', 'delegation', 'artifact'];
      if (!Array.isArray(entry.entries) || entry.entries.length !== expected.length) {
        return invalid(index, 'Incomplete event batch');
      }
      const hashes = entry.entries.map((event, i) => {
        assert.equal(event.seq, i + 1);
        assert.equal(event.eventType, expected[i]);
        assert.equal(event.decision, 'ALLOW');
        if (event.eventType === 'input') assert.equal(event.itemHash, taskHash);
        if (event.eventType === 'delegation') {
          assert.equal(event.itemHash, keccakHash({ child: plan[1].terms.grantId }));
        }
        assert.equal(event.eventHash, hashEvidenceEvent({ ...event, grantIdBytes32 }));
        return event.eventHash;
      });
      assert.equal(buildMerkleTree(grantIdBytes32, hashes).root, entry.root);
      if (auditContract) {
        const anchor = await auditContract.getAnchor(idToBytes32(taskId + '/events'));
        assert.equal(anchor.auditRoot, entry.root);
        assert.equal(anchor.grantId, grantIdBytes32);
        assert.equal(anchor.sessionIdHash, keccakHash(header.session));
        assert.equal(anchor.taskHash, taskHash);
      }
      batches.set(index, entry.entries.at(-1).itemHash);
    }
    if (type === 'outcome' || type === 'acknowledge') {
      if (!hops[index].acceptanceReceipts.length) return invalid(index, 'Result has no matching acceptance');
      if (typeof receivedAt !== 'string' || !Number.isFinite(Date.parse(receivedAt))) {
        return invalid(index, 'Missing or invalid outcome review time');
      }
      const { requesterId, providerId } = plan[index].terms;
      assert.equal(sender, type === 'outcome' ? providerId : requesterId);
      checkReport(receipt, hops[index].acceptanceReceipts[0], sender, result, keyRegistry);
      assert.ok(!reviewerTimes.has(receipt.signature));
      reviewerTimes.set(receipt.signature, receivedAt);
      hops[index].outcomeReceipts.push(receipt);
    }
  }
  for (const [index, hop] of hops.entries()) {
    if (!batches.has(index)) return invalid(index, 'Missing gateway event batch');
    if (hop.outcomeReceipts.some(r => r.payload.resultHash !== batches.get(index))) {
      return invalid(index, 'Gateway artifact does not match signed result');
    }
  }
  return evaluateMultiHopChain({
    chainId: header.session, expectedTaskIds: plan.map(h => h.terms.taskId),
    hops, keyRegistry, reviewerTimes, evaluationTime, auditContract,
  });
}
