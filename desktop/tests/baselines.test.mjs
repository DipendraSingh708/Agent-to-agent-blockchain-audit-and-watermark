import test from 'node:test';
import assert from 'node:assert/strict';

import { generatePartyKeyPair } from '../lib/crypto.mjs';
import { createAcceptanceReceipt, createOutcomeReceipt } from '../lib/receipts.mjs';
import { AuditStatus } from '../lib/checker.mjs';
import {
  evaluateVersion1Baseline,
  evaluateVersion2ReceiptsOnly,
  evaluateVersion3Completeness,
} from '../lib/baselines.mjs';

function makeFixture() {
  const supplierId = 'supplier-EMP-02';
  const carrierId = 'carrier-EMP-12';
  const supplierKeys = generatePartyKeyPair(supplierId);
  const carrierKeys = generatePartyKeyPair(carrierId);
  const keyRegistry = new Map([
    [supplierId, supplierKeys.publicKeyPem],
    [carrierId, carrierKeys.publicKeyPem],
  ]);

  const acceptedAt = '2023-04-17T10:38:41Z';
  const deadlineAt = '2023-04-19T10:38:41.000Z';
  const taskId = 'task-p-660006';
  const packageId = 'p-660006';

  const acceptance = createAcceptanceReceipt({
    taskId,
    parentQuoteId: 'quote-1',
    packageId,
    acceptedAt,
    deadlineAt,
    supplierId,
    carrierId,
    supplierPrivateKeyPem: supplierKeys.privateKeyPem,
    carrierPrivateKeyPem: carrierKeys.privateKeyPem,
  });

  return {
    supplierId,
    carrierId,
    supplierKeys,
    carrierKeys,
    keyRegistry,
    acceptedAt,
    deadlineAt,
    taskId,
    packageId,
    acceptance,
  };
}

test('V1 and V2 miss missing-outcome tasks at deadline, while V3 detects UNRESOLVED_AT_DEADLINE', () => {
  const f = makeFixture();
  const r1 = evaluateVersion1Baseline({
    localSupplierEvents: [{ type: 'DISPATCH_ALLOWED', taskId: f.taskId, time: f.acceptedAt }],
  });
  const r2 = evaluateVersion2ReceiptsOnly({
    outcomeReceipts: [],
    keyRegistry: f.keyRegistry,
    evaluationTime: f.deadlineAt,
  });
  const r3 = evaluateVersion3Completeness({
    acceptanceReceipts: [f.acceptance],
    outcomeReceipts: [],
    keyRegistry: f.keyRegistry,
    evaluationTime: f.deadlineAt,
  });

  assert.equal(r1.detectedProblem, false);
  assert.equal(r2.detectedProblem, false);
  assert.equal(r3.detectedProblem, true);
  assert.equal(r3.classification, AuditStatus.UNRESOLVED_AT_DEADLINE);
});

test('V2 detects conflicting outcomes when both valid receipts exist, and V3 detects them too', () => {
  const f = makeFixture();
  const sConflict = createOutcomeReceipt({
    taskId: f.taskId,
    packageId: f.packageId,
    outcomeType: 'cancelled',
    occurredAt: '2023-04-18T15:24:23Z',
    resultDetails: { reason: 'cancelled' },
    recordedBy: f.supplierId,
    signerPrivateKeyPem: f.supplierKeys.privateKeyPem,
  });
  const cCompleted = createOutcomeReceipt({
    taskId: f.taskId,
    packageId: f.packageId,
    outcomeType: 'completed',
    occurredAt: '2023-04-18T15:24:23Z',
    resultDetails: { delivered: true },
    recordedBy: f.carrierId,
    signerPrivateKeyPem: f.carrierKeys.privateKeyPem,
  });

  const r2 = evaluateVersion2ReceiptsOnly({
    outcomeReceipts: [sConflict, cCompleted],
    keyRegistry: f.keyRegistry,
    evaluationTime: f.deadlineAt,
  });
  const r3 = evaluateVersion3Completeness({
    acceptanceReceipts: [f.acceptance],
    outcomeReceipts: [sConflict, cCompleted],
    keyRegistry: f.keyRegistry,
    evaluationTime: f.deadlineAt,
  });

  assert.equal(r2.detectedProblem, true);
  assert.equal(r3.detectedProblem, true);
  assert.equal(r3.classification, AuditStatus.CONFLICTING_OUTCOMES);
});

test('V3 recovers single-party omission without raising a false alarm', () => {
  const f = makeFixture();
  const cCompleted = createOutcomeReceipt({
    taskId: f.taskId,
    packageId: f.packageId,
    outcomeType: 'completed',
    occurredAt: '2023-04-18T15:24:23Z',
    resultDetails: { delivered: true },
    recordedBy: f.carrierId,
    signerPrivateKeyPem: f.carrierKeys.privateKeyPem,
  });

  const r3 = evaluateVersion3Completeness({
    acceptanceReceipts: [f.acceptance],
    outcomeReceipts: [cCompleted],
    keyRegistry: f.keyRegistry,
    evaluationTime: f.deadlineAt,
  });

  assert.equal(r3.detectedProblem, false);
  assert.equal(r3.recoveredFromSingleParty, true);
  assert.equal(r3.classification, AuditStatus.CONFIRMED_SINGLE_PARTY);
});
