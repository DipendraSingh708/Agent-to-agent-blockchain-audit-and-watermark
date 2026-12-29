import { verifyAcceptanceReceipt, verifyOutcomeReceipt } from './receipts.mjs';

export const AuditStatus = Object.freeze({
  CONFIRMED_BOTH: 'CONFIRMED_BOTH',
  CONFIRMED_SINGLE_PARTY: 'CONFIRMED_SINGLE_PARTY',
  CONFIRMED_LATE: 'CONFIRMED_LATE',
  UNRESOLVED_AT_DEADLINE: 'UNRESOLVED_AT_DEADLINE',
  PENDING_BEFORE_DEADLINE: 'PENDING_BEFORE_DEADLINE',
  FAILED_OR_CANCELLED: 'FAILED_OR_CANCELLED',
  CONFLICTING_OUTCOMES: 'CONFLICTING_OUTCOMES',
  INVALID_EVIDENCE: 'INVALID_EVIDENCE',
});

/**
 * Evaluate audit completeness for an accepted task at a specific evaluationTime.
 */
export function evaluateTaskAudit({
  acceptanceReceipts = [],
  outcomeReceipts = [],
  keyRegistry,
  evaluationTime,
}) {
  const evalMs = Date.parse(evaluationTime);
  if (Number.isNaN(evalMs)) {
    throw new Error(`Invalid evaluationTime: ${evaluationTime}`);
  }

  const validAcceptances = [];
  const invalidAcceptances = [];

  for (const receipt of acceptanceReceipts) {
    const check = verifyAcceptanceReceipt(receipt, keyRegistry);
    if (check.valid && Date.parse(receipt.payload.acceptedAt) <= evalMs) {
      validAcceptances.push(receipt);
    } else {
      invalidAcceptances.push({ receipt, errors: check.valid ? ['Acceptance is after review time'] : check.errors });
    }
  }

  if (validAcceptances.length === 0) {
    return {
      status: AuditStatus.INVALID_EVIDENCE,
      reason: 'No valid dual-signed acceptance receipt provided',
      invalidAcceptances,
      invalidOutcomes: [],
    };
  }

  // Ensure all provided acceptance receipts agree on the same task contract
  const base = validAcceptances[0].payload;
  for (let i = 1; i < validAcceptances.length; i += 1) {
    if (validAcceptances[i].receiptHash !== validAcceptances[0].receiptHash) {
      return {
        status: AuditStatus.CONFLICTING_OUTCOMES,
        taskId: base.taskId,
        packageId: base.packageId,
        reason: 'Conflicting acceptance receipts across parties',
      };
    }
  }

  const deadlineMs = Date.parse(base.deadlineAt);
  const authorizedParties = new Set([base.supplierId, base.carrierId]);

  const validOutcomesVisible = [];
  const invalidOutcomes = [];

  for (const receipt of outcomeReceipts) {
    const check = verifyOutcomeReceipt(receipt, keyRegistry);
    if (!check.valid) {
      invalidOutcomes.push({ receipt, errors: check.errors });
      continue;
    }
    const { taskId, packageId, recordedBy } = receipt.payload;
    if (taskId !== base.taskId || packageId !== base.packageId) {
      invalidOutcomes.push({ receipt, errors: ['Outcome taskId/packageId mismatch'] });
      continue;
    }
    if (!authorizedParties.has(recordedBy)) {
      invalidOutcomes.push({ receipt, errors: [`Unauthorized outcome signer: ${recordedBy}`] });
      continue;
    }

    const receivedAt = receipt.receivedByReviewerAt;
    const receivedMs = Date.parse(receivedAt);
    const occurredMs = Date.parse(receipt.payload.occurredAt);
    if (typeof receivedAt !== 'string' || typeof receipt.payload.occurredAt !== 'string' ||
        !(Date.parse(base.acceptedAt) <= occurredMs && occurredMs <= receivedMs)) {
      const reason = 'Invalid chronology of acceptance, outcome or reviewer arrival';
      invalidOutcomes.push({ receipt, errors: [reason] });
      return { status: AuditStatus.INVALID_EVIDENCE, taskId: base.taskId, packageId: base.packageId,
        reason, invalidOutcomes };
    }
    if (receivedMs <= evalMs) {
      validOutcomesVisible.push({
        receipt,
        receivedAt,
        receivedMs,
        onTime: receivedMs <= deadlineMs,
      });
    }
  }

  // Case 1: No valid outcome receipt has arrived by evaluationTime
  if (validOutcomesVisible.length === 0) {
    if (evalMs >= deadlineMs) {
      return {
        status: AuditStatus.UNRESOLVED_AT_DEADLINE,
        taskId: base.taskId,
        packageId: base.packageId,
        deadlineAt: base.deadlineAt,
        evaluationTime,
        unresolvedAtDeadline: true,
        reason: 'Accepted task has no valid outcome receipt by deadline',
        invalidOutcomes,
      };
    }
    return {
      status: AuditStatus.PENDING_BEFORE_DEADLINE,
      taskId: base.taskId,
      packageId: base.packageId,
      deadlineAt: base.deadlineAt,
      evaluationTime,
      unresolvedAtDeadline: false,
      reason: 'Task is within deadline and awaiting outcome receipt',
      invalidOutcomes,
    };
  }

  // Case 2: Check for conflicting valid outcome receipts (different type, time, or resultHash)
  const first = validOutcomesVisible[0].receipt.payload;
  const hasConflict = validOutcomesVisible.some(({ receipt }) => {
    const p = receipt.payload;
    return (
      p.outcomeType !== first.outcomeType ||
      p.occurredAt !== first.occurredAt ||
      p.resultHash !== first.resultHash
    );
  });

  if (hasConflict) {
    return {
      status: AuditStatus.CONFLICTING_OUTCOMES,
      taskId: base.taskId,
      packageId: base.packageId,
      deadlineAt: base.deadlineAt,
      evaluationTime,
      outcomes: validOutcomesVisible.map((v) => v.receipt.payload),
      reason: 'Parties submitted conflicting signed outcome receipts',
      invalidOutcomes,
    };
  }

  // Case 3: Consistent valid outcome(s)
  const presentParties = [...new Set(validOutcomesVisible.map((v) => v.receipt.payload.recordedBy))];
  const missingParties = [...authorizedParties].filter((p) => !presentParties.includes(p));
  const anyOnTime = validOutcomesVisible.some((v) => v.onTime);
  const earliestReceivedAt = validOutcomesVisible
    .slice()
    .sort((a, b) => a.receivedMs - b.receivedMs)[0].receivedAt;

  if (first.outcomeType === 'failed' || first.outcomeType === 'cancelled') {
    return {
      status: AuditStatus.FAILED_OR_CANCELLED,
      taskId: base.taskId,
      packageId: base.packageId,
      outcomeType: first.outcomeType,
      occurredAt: first.occurredAt,
      deadlineAt: base.deadlineAt,
      evaluationTime,
      onTime: anyOnTime,
      presentParties,
      missingParties,
      reason: `Task closed with signed ${first.outcomeType} outcome`,
      invalidOutcomes,
    };
  }

  if (!anyOnTime) {
    return {
      status: AuditStatus.CONFIRMED_LATE,
      taskId: base.taskId,
      packageId: base.packageId,
      outcomeType: first.outcomeType,
      occurredAt: first.occurredAt,
      deadlineAt: base.deadlineAt,
      evaluationTime,
      earliestReceivedAt,
      unresolvedAtDeadline: true,
      presentParties,
      missingParties,
      reason: 'Task was unresolved at deadline; valid delivery receipt arrived late',
      invalidOutcomes,
    };
  }

  if (missingParties.length === 0) {
    return {
      status: AuditStatus.CONFIRMED_BOTH,
      taskId: base.taskId,
      packageId: base.packageId,
      outcomeType: first.outcomeType,
      occurredAt: first.occurredAt,
      deadlineAt: base.deadlineAt,
      evaluationTime,
      presentParties,
      missingParties: [],
      reason: 'Both supplier and carrier provided matching valid outcome receipts',
      invalidOutcomes,
    };
  }

  return {
    status: AuditStatus.CONFIRMED_SINGLE_PARTY,
    taskId: base.taskId,
    packageId: base.packageId,
    outcomeType: first.outcomeType,
    occurredAt: first.occurredAt,
    deadlineAt: base.deadlineAt,
    evaluationTime,
    presentParties,
    missingParties,
    reason: `Delivery confirmed from ${presentParties.join(', ')}; omitted by ${missingParties.join(', ')}`,
    invalidOutcomes,
  };
}

/**
 * Evaluate a task both at its deadline and at a subsequent audit checkpoint,
 * preserving whether it was unresolved at the deadline before late arrival.
 */
export function evaluateTaskLifecycle({
  acceptanceReceipts,
  outcomeReceipts,
  keyRegistry,
  deadlineAt,
  finalCheckTime,
}) {
  const atDeadline = evaluateTaskAudit({
    acceptanceReceipts,
    outcomeReceipts,
    keyRegistry,
    evaluationTime: deadlineAt,
  });

  if (!finalCheckTime || Date.parse(finalCheckTime) <= Date.parse(deadlineAt)) {
    return { atDeadline, atFinalCheck: atDeadline };
  }

  const atFinalCheck = evaluateTaskAudit({
    acceptanceReceipts,
    outcomeReceipts,
    keyRegistry,
    evaluationTime: finalCheckTime,
  });

  return { atDeadline, atFinalCheck };
}
