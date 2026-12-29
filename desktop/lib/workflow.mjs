import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { keccakHash } from './jcs-keccak.mjs';
import { createPolicyRule, verifySignedOutcomeV2 } from './completeness-checker.mjs';

export const roles = ['Buyer', 'Supplier', 'Carrier'];
export const { rule: policyRule } = createPolicyRule({});
export const order = { part: 'BAT-3302', quantity: 2, region: 'local' };

// Local Windows processes can sample different clock ticks. Never backdate a
// reviewer timestamp or change the deadline to accommodate a sender.
export async function waitForTimestamp(value) {
  const ahead = Date.parse(value) - Date.now();
  if (!Number.isFinite(ahead) || ahead > 50) throw Error('Invalid or future event time');
  if (ahead > 0) await delay(ahead + 2);
}

export function planFor(session, registry, deadlineAt, purchase = order) {
  assert.ok(typeof purchase.part === 'string' && purchase.part.length > 0);
  assert.ok(Number.isSafeInteger(purchase.quantity) && purchase.quantity > 0 &&
    Number.isSafeInteger(175 * purchase.quantity), 'Invalid order quantity');
  assert.ok(typeof purchase.region === 'string' && purchase.region.length > 0);
  return ['purchase', 'delivery'].map((name, index) => {
    const requesterId = roles[index], providerId = roles[index + 1];
    const task = index === 0 ? purchase : { quantity: purchase.quantity, region: purchase.region };
    return {
      task,
      terms: {
        receiptType: 'TASK_ACCEPTANCE_V2', caseOrChainId: session,
        taskId: session + '/' + name, parentTaskId: index ? session + '/purchase' : null,
        grantId: session + '/grant/' + name, requesterId, providerId, deadlineAt,
        policyRuleHash: keccakHash(policyRule), taskHash: keccakHash(task),
        identityHash: keccakHash([registry.get(requesterId), registry.get(providerId)]),
      },
    };
  });
}

export function checkTerms(payload, hop) {
  const { acceptedAt, challenge, ...terms } = payload;
  assert.equal(typeof challenge, 'string');
  assert.equal(challenge.length, 36);
  assert.deepEqual(terms, hop.terms);
  const t = Date.parse(acceptedAt);
  assert.ok(t <= Date.now() && t < Date.parse(terms.deadlineAt), 'Bad acceptance ' + acceptedAt + ' at ' + new Date().toISOString());
}

export function checkReport(receipt, acceptance, signer, result, registry) {
  assert.ok(verifySignedOutcomeV2(receipt, registry).valid);
  const { caseOrChainId, taskId, parentTaskId } = acceptance.payload;
  const { occurredAt } = receipt.payload;
  assert.deepEqual(receipt.payload, {
    receiptType: 'TASK_OUTCOME_V2', acceptanceHash: acceptance.acceptanceHash,
    caseOrChainId, taskId, parentTaskId, occurredAt, recordedBy: signer,
    outcomeType: 'completed', resultHash: keccakHash(result),
  });
  const now = Date.now();
  assert.ok(Date.parse(occurredAt) >= Date.parse(acceptance.payload.acceptedAt) &&
    Date.parse(occurredAt) <= now, 'Chronology ' + [acceptance.payload.acceptedAt, occurredAt, new Date(now).toISOString()].join(' / '));
}
