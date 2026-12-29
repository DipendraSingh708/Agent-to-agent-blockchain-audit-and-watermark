import assert from 'node:assert/strict';
import { keccakHash, idToBytes32, verifyJcsSignature } from './jcs-keccak.mjs';
import { planFor } from './workflow.mjs';

function unique(entries, type) {
  const records = entries.filter(e => e.type === type);
  assert.equal(records.length, 1, 'Expected one ' + type);
  return records[0];
}

// An archive can establish local consistency. Only the live path checks the
// transaction and the grant-bound planning commitment on the selected chain.
export function checkPlanningJournal(entries) {
  const [header] = entries;
  const plan = unique(entries, 'planning');
  const anchor = unique(entries, 'planning-anchor');
  const registry = new Map(header.keys);
  const { terms } = planFor(header.session, registry, header.deadlineAt, header.order)[0];
  assert.equal(plan.sender, 'Supplier');
  assert.equal(plan.index, 0);
  assert.equal(anchor.index, 0);
  assert.equal(plan.trace.taskId, terms.taskId);
  assert.ok(verifyJcsSignature(plan.trace, plan.signature, registry.get('Supplier')), 'Bad plan signature');
  const expected = {
    anchorId: idToBytes32(terms.taskId + '/planning/v1'),
    grantId: idToBytes32(terms.grantId), sessionIdHash: keccakHash(header.session),
    taskHash: terms.taskHash, auditRoot: keccakHash(plan.trace),
  };
  for (const [k,v] of Object.entries(expected)) assert.equal(anchor[k],v,'Unexpected '+k);
  const shipping = entries.findIndex(e => e.type === 'acknowledge' && e.index === 1);
  const quoted = entries.findIndex(e => e.type === 'outcome' && e.index === 0);
  assert.ok(shipping >= 0 && shipping < entries.indexOf(plan) && entries.indexOf(plan) < entries.indexOf(anchor)
    && entries.indexOf(anchor) < quoted, 'Planning commitment out of sequence');
  const tx = entries.filter(e => e.type === 'transaction' && e.hash === anchor.transactionHash);
  assert.equal(tx.length,1);
  assert.equal(tx[0].block,anchor.block);
  return { anchor, trace:plan.trace };
}

export async function verifyPlanningCommitment(entries, env) {
  const { anchor } = checkPlanningJournal(entries);
  const { registry, grantContract, auditContract } = env.contracts;
  const header = entries[0];
  assert.equal(header.addresses.audit, await auditContract.getAddress());
  const [saved, isPlanning, receipt, grant, capability] = await Promise.all([
    auditContract.getAnchor(anchor.anchorId), auditContract.isPlanningRoot(anchor.anchorId),
    env.provider.getTransactionReceipt(anchor.transactionHash), grantContract.getGrant(anchor.grantId),
    registry.getCapability(idToBytes32('Supplier'), idToBytes32('quote')),
  ]);
  assert.equal(isPlanning, true);
  assert.equal(capability.agentCardHash, keccakHash({name:'Supplier', publicKey:new Map(header.keys).get('Supplier')}));
  assert.equal(grant.taskHash, anchor.taskHash);
  assert.equal(grant.providerAgentId, idToBytes32('Supplier'));
  assert.equal(grant.issuer, saved.anchoredBy);
  for (const k of ['anchorId','grantId','sessionIdHash','taskHash','auditRoot']) assert.equal(saved[k], anchor[k]);
  assert.equal(receipt?.status, 1);
  assert.equal(receipt.blockNumber, anchor.block);
  assert.equal(receipt.from, grant.issuer);
  assert.equal(receipt.to, header.addresses.audit);
  const event = receipt.logs.filter(l => l.address === receipt.to)
    .map(l => auditContract.interface.parseLog(l)).find(e => e?.name === 'AuditRootAnchored');
  assert.equal(event?.args.anchorId, anchor.anchorId);
  assert.equal(event.args.auditRoot, anchor.auditRoot);
  assert.equal(event.args.grantId, anchor.grantId);
  return { ...anchor, status:'VERIFIED', contract:receipt.to, gasUsed:receipt.gasUsed.toString(), blockHash:receipt.blockHash };
}
