import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePartyKeyPair } from '../lib/crypto.mjs';
import { createAcceptanceReceipt, createOutcomeReceipt } from '../lib/receipts.mjs';
import { evaluateTaskAudit } from '../lib/checker.mjs';

const a = generatePartyKeyPair('Supplier'), b = generatePartyKeyPair('Carrier');
const acceptedAt = '2026-01-01T10:00:00Z', deadlineAt = '2026-01-01T11:00:00Z';
const before = '2026-01-01T09:59:59Z';
const ids = { taskId:'t', packageId:'p' };
function review({ terms, outcome, carrier = b, change } = {}) {
  const acceptance = createAcceptanceReceipt({
    ...ids, parentQuoteId:'q', acceptedAt, deadlineAt,
    supplierId:a.partyId, supplierPrivateKeyPem:a.privateKeyPem,
    carrierId:b.partyId, carrierPrivateKeyPem:carrier.privateKeyPem, ...terms,
  });
  const outcomeReceipts = [a,carrier].map(k => createOutcomeReceipt({
    ...ids, outcomeType:'completed', occurredAt:deadlineAt,
    recordedBy:k.partyId, signerPrivateKeyPem:k.privateKeyPem, ...outcome,
  }));
  change?.(outcomeReceipts);
  return evaluateTaskAudit({ acceptanceReceipts:[acceptance], outcomeReceipts,
    keyRegistry:new Map([[a.partyId,a.publicKeyPem],[b.partyId,carrier.publicKeyPem]]),
    evaluationTime:deadlineAt });
}

test('two party labels cannot use one key even with different PEM whitespace', () => {
  const carrier = { ...a, partyId:b.partyId, publicKeyPem:a.publicKeyPem.replaceAll('\n','\r\n') };
  assert.equal(review({carrier}).status, 'INVALID_EVIDENCE');
  assert.equal(review({terms:{carrierId:a.partyId,carrierPrivateKeyPem:a.privateKeyPem}}).status, 'INVALID_EVIDENCE');
});

test('delivery chronology permits the deadline itself and rejects impossible times', () => {
  assert.equal(review().status,'CONFIRMED_BOTH');
  for (const terms of [{acceptedAt:'invalid'}, {deadlineAt:'invalid'}, {deadlineAt:before}]) {
    assert.equal(review({terms}).status,'INVALID_EVIDENCE');
  }
  for (const outcome of [{occurredAt:before},{receivedByReviewerAt:acceptedAt},{occurredAt:'invalid'}]) {
    assert.equal(review({outcome}).status,'INVALID_EVIDENCE');
  }
  assert.equal(review({change: rows => delete rows[0].receivedByReviewerAt}).status,'INVALID_EVIDENCE');
});

test('altered receipt digest cannot count as a second confirmation', () => {
  const result = review({change: rows => { rows[1].receiptHash = 'invalid'; }});
  assert.equal(result.status,'CONFIRMED_SINGLE_PARTY');
  assert.equal(result.invalidOutcomes.length,1);
});
