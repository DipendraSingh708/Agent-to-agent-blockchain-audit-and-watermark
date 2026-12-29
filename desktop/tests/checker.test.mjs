import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { generatePartyKeyPair } from '../lib/crypto.mjs';
import { loadDeliveryAuditEvents, getPackageTimeline } from '../lib/dataset.mjs';
import { createAcceptanceReceipt, createOutcomeReceipt } from '../lib/receipts.mjs';
import { AuditStatus, evaluateTaskAudit, evaluateTaskLifecycle } from '../lib/checker.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const csvPath = resolve(process.env.A2A_HOME,'datasets','delivery_audit_events (2026).csv');

function setupP660006Fixture() {
  const { events, packagesMap } = loadDeliveryAuditEvents(csvPath);
  const pkg = getPackageTimeline(packagesMap, 'p-660006');

  const supplierId = `supplier-${pkg.sendEvent.forwarderCode}`;
  const carrierId = `carrier-${pkg.sendEvent.shipperCode}`;
  const supplierKeys = generatePartyKeyPair(supplierId);
  const carrierKeys = generatePartyKeyPair(carrierId);
  const keyRegistry = new Map([
    [supplierId, supplierKeys.publicKeyPem],
    [carrierId, carrierKeys.publicKeyPem],
  ]);

  const acceptedAt = pkg.sendEvent.eventTime;
  const deadlineAt = new Date(Date.parse(acceptedAt) + 48 * 60 * 60 * 1000).toISOString();
  const taskId = `task-${pkg.packageId}`;

  const acceptance = createAcceptanceReceipt({
    taskId,
    parentQuoteId: 'quote-500-parts',
    packageId: pkg.packageId,
    acceptedAt,
    deadlineAt,
    supplierId,
    carrierId,
    supplierPrivateKeyPem: supplierKeys.privateKeyPem,
    carrierPrivateKeyPem: carrierKeys.privateKeyPem,
  });

  const sharedDetails = { freightPriceUsd: 420.5, packageId: pkg.packageId };

  return {
    events,
    packagesMap,
    pkg,
    taskId,
    acceptedAt,
    deadlineAt,
    supplierId,
    carrierId,
    supplierKeys,
    carrierKeys,
    keyRegistry,
    acceptance,
    sharedDetails,
  };
}

test('cleaned dataset matches expected event and package counts including p-660006', () => {
  const { events, packagesMap, pkg } = setupP660006Fixture();
  assert.equal(packagesMap.size, 1128);
  assert.equal(events.length, 2567);

  let packagesWithRetries = 0;
  for (const p of packagesMap.values()) {
    assert.ok(p.sendEvent);
    assert.ok(p.deliveredEvent);
    if (p.failedEvents.length > 0) packagesWithRetries += 1;
  }
  assert.equal(packagesWithRetries, 214);

  assert.equal(pkg.sendEvent.eventTime, '2023-04-17T10:38:41Z');
  assert.equal(pkg.failedEvents.length, 1);
  assert.equal(pkg.failedEvents[0].eventTime, '2023-04-17T16:13:05Z');
  assert.equal(pkg.deliveredEvent.eventTime, '2023-04-18T15:24:23Z');
});

test('1. both supplier and carrier supply matching valid outcome receipts on time', () => {
  const f = setupP660006Fixture();
  const supplierOut = createOutcomeReceipt({
    taskId: f.taskId,
    packageId: f.pkg.packageId,
    outcomeType: 'completed',
    occurredAt: f.pkg.deliveredEvent.eventTime,
    resultDetails: f.sharedDetails,
    recordedBy: f.supplierId,
    signerPrivateKeyPem: f.supplierKeys.privateKeyPem,
  });
  const carrierOut = createOutcomeReceipt({
    taskId: f.taskId,
    packageId: f.pkg.packageId,
    outcomeType: 'completed',
    occurredAt: f.pkg.deliveredEvent.eventTime,
    resultDetails: f.sharedDetails,
    recordedBy: f.carrierId,
    signerPrivateKeyPem: f.carrierKeys.privateKeyPem,
  });

  const result = evaluateTaskAudit({
    acceptanceReceipts: [f.acceptance],
    outcomeReceipts: [supplierOut, carrierOut],
    keyRegistry: f.keyRegistry,
    evaluationTime: f.deadlineAt,
  });

  assert.equal(result.status, AuditStatus.CONFIRMED_BOTH);
  assert.deepEqual(result.missingParties, []);
});

test('2. supplier omits receipt from its log; carrier copy still confirms delivery', () => {
  const f = setupP660006Fixture();
  const carrierOut = createOutcomeReceipt({
    taskId: f.taskId,
    packageId: f.pkg.packageId,
    outcomeType: 'completed',
    occurredAt: f.pkg.deliveredEvent.eventTime,
    resultDetails: f.sharedDetails,
    recordedBy: f.carrierId,
    signerPrivateKeyPem: f.carrierKeys.privateKeyPem,
  });

  const result = evaluateTaskAudit({
    acceptanceReceipts: [f.acceptance],
    outcomeReceipts: [carrierOut],
    keyRegistry: f.keyRegistry,
    evaluationTime: f.deadlineAt,
  });

  assert.equal(result.status, AuditStatus.CONFIRMED_SINGLE_PARTY);
  assert.deepEqual(result.presentParties, [f.carrierId]);
  assert.deepEqual(result.missingParties, [f.supplierId]);
});

test('3. no outcome receipt by deadline flags UNRESOLVED_AT_DEADLINE despite ground-truth delivery', () => {
  const f = setupP660006Fixture();

  const result = evaluateTaskAudit({
    acceptanceReceipts: [f.acceptance],
    outcomeReceipts: [],
    keyRegistry: f.keyRegistry,
    evaluationTime: f.deadlineAt,
  });

  assert.equal(result.status, AuditStatus.UNRESOLVED_AT_DEADLINE);
  assert.equal(result.unresolvedAtDeadline, true);
  assert.ok(f.pkg.deliveredEvent); // Ground truth proves package was delivered, but evidence is missing
});

test('4. outcome receipt arriving 12m after deadline preserves unresolved-at-deadline and confirms late', () => {
  const f = setupP660006Fixture();
  const lateTime = new Date(Date.parse(f.deadlineAt) + 12 * 60 * 1000).toISOString();

  const lateCarrierOut = createOutcomeReceipt({
    taskId: f.taskId,
    packageId: f.pkg.packageId,
    outcomeType: 'completed',
    occurredAt: f.pkg.deliveredEvent.eventTime,
    resultDetails: f.sharedDetails,
    recordedBy: f.carrierId,
    signerPrivateKeyPem: f.carrierKeys.privateKeyPem,
    receivedByReviewerAt: lateTime,
  });

  const lifecycle = evaluateTaskLifecycle({
    acceptanceReceipts: [f.acceptance],
    outcomeReceipts: [lateCarrierOut],
    keyRegistry: f.keyRegistry,
    deadlineAt: f.deadlineAt,
    finalCheckTime: lateTime,
  });

  assert.equal(lifecycle.atDeadline.status, AuditStatus.UNRESOLVED_AT_DEADLINE);
  assert.equal(lifecycle.atFinalCheck.status, AuditStatus.CONFIRMED_LATE);
  assert.equal(lifecycle.atFinalCheck.unresolvedAtDeadline, true);
  assert.equal(lifecycle.atFinalCheck.earliestReceivedAt, lateTime);
});

test('5. conflicting outcome receipts from supplier and carrier are flagged', () => {
  const f = setupP660006Fixture();
  const supplierCancelled = createOutcomeReceipt({
    taskId: f.taskId,
    packageId: f.pkg.packageId,
    outcomeType: 'cancelled',
    occurredAt: f.pkg.deliveredEvent.eventTime,
    resultDetails: { note: 'Cancelled' },
    recordedBy: f.supplierId,
    signerPrivateKeyPem: f.supplierKeys.privateKeyPem,
  });
  const carrierCompleted = createOutcomeReceipt({
    taskId: f.taskId,
    packageId: f.pkg.packageId,
    outcomeType: 'completed',
    occurredAt: f.pkg.deliveredEvent.eventTime,
    resultDetails: f.sharedDetails,
    recordedBy: f.carrierId,
    signerPrivateKeyPem: f.carrierKeys.privateKeyPem,
  });

  const result = evaluateTaskAudit({
    acceptanceReceipts: [f.acceptance],
    outcomeReceipts: [supplierCancelled, carrierCompleted],
    keyRegistry: f.keyRegistry,
    evaluationTime: f.deadlineAt,
  });

  assert.equal(result.status, AuditStatus.CONFLICTING_OUTCOMES);
  assert.equal(result.outcomes.length, 2);
});

test('6. explicit signed failed outcome is distinguished from missing record', () => {
  const f = setupP660006Fixture();
  const carrierFailed = createOutcomeReceipt({
    taskId: f.taskId,
    packageId: f.pkg.packageId,
    outcomeType: 'failed',
    occurredAt: f.pkg.failedEvents[0].eventTime,
    resultDetails: { reason: 'Recipient unavailable' },
    recordedBy: f.carrierId,
    signerPrivateKeyPem: f.carrierKeys.privateKeyPem,
  });

  const result = evaluateTaskAudit({
    acceptanceReceipts: [f.acceptance],
    outcomeReceipts: [carrierFailed],
    keyRegistry: f.keyRegistry,
    evaluationTime: f.deadlineAt,
  });

  assert.equal(result.status, AuditStatus.FAILED_OR_CANCELLED);
  assert.equal(result.outcomeType, 'failed');
});

test('7. tampered outcome receipt signature is rejected and treated as missing valid evidence', () => {
  const f = setupP660006Fixture();
  const carrierOut = createOutcomeReceipt({
    taskId: f.taskId,
    packageId: f.pkg.packageId,
    outcomeType: 'completed',
    occurredAt: f.pkg.deliveredEvent.eventTime,
    resultDetails: f.sharedDetails,
    recordedBy: f.carrierId,
    signerPrivateKeyPem: f.carrierKeys.privateKeyPem,
  });

  // Tamper with payload after signing
  carrierOut.payload.outcomeType = 'cancelled';

  const result = evaluateTaskAudit({
    acceptanceReceipts: [f.acceptance],
    outcomeReceipts: [carrierOut],
    keyRegistry: f.keyRegistry,
    evaluationTime: f.deadlineAt,
  });

  assert.equal(result.status, AuditStatus.UNRESOLVED_AT_DEADLINE);
  assert.equal(result.invalidOutcomes.length, 1);
});

test('8. tampered acceptance receipt is rejected as INVALID_EVIDENCE', () => {
  const f = setupP660006Fixture();
  f.acceptance.payload.deadlineAt = '2099-01-01T00:00:00Z';

  const result = evaluateTaskAudit({
    acceptanceReceipts: [f.acceptance],
    outcomeReceipts: [],
    keyRegistry: f.keyRegistry,
    evaluationTime: f.deadlineAt,
  });

  assert.equal(result.status, AuditStatus.INVALID_EVIDENCE);
  assert.equal(result.invalidAcceptances.length, 1);
});
