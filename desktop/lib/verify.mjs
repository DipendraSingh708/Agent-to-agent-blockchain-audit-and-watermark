import assert from 'node:assert/strict';
import { auditJournal } from './reviewer.mjs';
import { checkPlanningJournal } from './planning-proof.mjs';
import { idToBytes32, verifyJcsSignature } from './jcs-keccak.mjs';
import { choiceOf } from './planner.mjs';

export function verifyPlan(entry, header) {
  assert.equal(entry.trace.taskId, header.session+'/purchase');
  assert.ok(verifyJcsSignature(entry.trace,entry.signature,new Map(header.keys).get('Supplier')));
  choiceOf(entry.trace);
}

export async function deadlineChecks(entries, observer) {
  const tests = [];
  for (const index of [0,1]) {
    const one = entries.filter(e => e.index !== index || e.type !== 'acknowledge');
    const missing = one.filter(e => e.index !== index || e.type !== 'outcome');
    const deadline = entries[0].deadlineAt;
    const pending = await auditJournal(missing, null, new Date(Date.parse(deadline)-1).toISOString());
    const recovered = await auditJournal(one, null, deadline);
    const unresolved = await auditJournal(missing, null, deadline);
    assert.equal(pending.chainStatus, 'CHAIN_PENDING');
    assert.equal(recovered.chainStatus, 'CHAIN_RECOVERED_SINGLE_PARTY');
    assert.equal(unresolved.chainStatus, 'CHAIN_UNRESOLVED_AT_DEADLINE');
    assert.equal(unresolved.brokenAtHop, index);
    const state = observer.inspect(missing)[index];
    assert.equal(state.status, 'ON_TIME');
    tests.push({ index, single: recovered.chainStatus, before:pending.chainStatus,
      missing:unresolved.chainStatus, identified:unresolved.brokenAtHop, independent:state.status });
  }
  return tests;
}

export async function checkRevocation(entries,env) {
  const { anchor } = checkPlanningJournal(entries);
  const childId = idToBytes32(entries[0].session+'/grant/delivery');
  const {grantContract,auditContract} = env.contracts;
  const child = await grantContract.getGrant(childId);
  assert.equal(child.parentGrantId,anchor.grantId);
  for (const id of [anchor.grantId,childId]) assert.equal(await grantContract.isGrantActive(id),false);
  // A fresh ID excludes a revert caused just by reusing a commitment.
  await assert.rejects(auditContract.connect(env.signers.owner).anchorPlanningRoot.staticCall(
    idToBytes32(entries[0].session+'/after'),anchor.grantId,anchor.sessionIdHash,anchor.taskHash,anchor.auditRoot),
    e => e.code === 'CALL_EXCEPTION' && /inactive or revoked/i.test(e.message));
}
