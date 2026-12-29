import { verifyAcceptanceReceipt, verifyOutcomeReceipt } from './receipts.mjs';
import { AuditStatus, evaluateTaskAudit } from './checker.mjs';

/**
 * Version 1 (local-log control):
 * Checks local gateway permission/dispatch log integrity only.
 * Does not require dual-signed acceptance receipts or perform deadline-based outcome matching.
 */
export function evaluateVersion1Baseline({ localSupplierEvents = [] }) {
  // V1 only checks whether the local gateway recorded a dispatch/allow event and kept its own log intact.
  const hasDispatch = localSupplierEvents.some((e) => e.type === 'DISPATCH_ALLOWED');
  const localOutcomes = localSupplierEvents.filter((e) => e.type === 'LOCAL_OUTCOME');

  const facts = localOutcomes.map(e => JSON.stringify([e.outcomeType, e.time, e.resultHash]));
  if (new Set(facts).size > 1) {
    return { detectedProblem: true, classification: 'LOCAL_CONFLICT' };
  }
  if (!hasDispatch) {
    // If the supplier omitted the task from its local log, V1 sees nothing at all.
    return {
      detectedProblem: false,
      classification: 'NO_LOCAL_RECORD_VISIBLE',
    };
  }

  if (localOutcomes.length === 0) {
    // V1 has no deadline-driven completeness checker across parties.
    return {
      detectedProblem: false,
      classification: 'LOGGED_DISPATCH_ONLY',
    };
  }

  return {
    detectedProblem: false,
    classification: 'LOCAL_OUTCOME_RECORDED',
  };
}

/**
 * Version 2 (SC-A2A + Signed Receipts, No Acceptance-Driven Deadline Checker):
 * Verifies signatures on whatever outcome receipts are submitted,
 * and can spot conflicting signed outcomes if both arrive,
 * but does not start from acceptance receipts at the deadline to flag missing outcomes.
 */
export function evaluateVersion2ReceiptsOnly({
  outcomeReceipts = [],
  keyRegistry,
  evaluationTime,
}) {
  const evalMs = Date.parse(evaluationTime);
  const validOutcomes = [];

  for (const receipt of outcomeReceipts) {
    const check = verifyOutcomeReceipt(receipt, keyRegistry);
    if (!check.valid) continue;
    const receivedMs = Date.parse(receipt.receivedByReviewerAt ?? receipt.payload.occurredAt);
    if (receivedMs <= evalMs) {
      validOutcomes.push(receipt);
    }
  }

  if (validOutcomes.length === 0) {
    // Without acceptance-driven deadline checking, missing outcomes are invisible to V2.
    return {
      detectedProblem: false,
      classification: 'NO_OUTCOME_SUBMITTED_UNCHECKED',
    };
  }

  const first = validOutcomes[0].payload;
  const hasConflict = validOutcomes.some((r) => {
    const p = r.payload;
    return (
      p.outcomeType !== first.outcomeType ||
      p.occurredAt !== first.occurredAt ||
      p.resultHash !== first.resultHash
    );
  });

  if (hasConflict) {
    return {
      detectedProblem: true,
      classification: 'CONFLICTING_OUTCOMES',
    };
  }

  return {
    detectedProblem: false,
    classification: 'OUTCOME_SIGNATURE_VALID',
  };
}

/**
 * Version 3 (Proposed Extension: Dual-Signed Receipts + Deadline Audit Completeness Checker):
 * Starts from dual-signed acceptance receipts and reconciles both parties' evidence at deadline.
 */
export function evaluateVersion3Completeness({
  acceptanceReceipts,
  outcomeReceipts,
  keyRegistry,
  evaluationTime,
}) {
  const result = evaluateTaskAudit({
    acceptanceReceipts,
    outcomeReceipts,
    keyRegistry,
    evaluationTime,
  });

  const problemStatuses = new Set([
    AuditStatus.UNRESOLVED_AT_DEADLINE,
    AuditStatus.CONFLICTING_OUTCOMES,
    AuditStatus.CONFIRMED_LATE,
    AuditStatus.INVALID_EVIDENCE,
  ]);

  return {
    detectedProblem: problemStatuses.has(result.status),
    recoveredFromSingleParty: result.status === AuditStatus.CONFIRMED_SINGLE_PARTY,
    classification: result.status,
    result,
  };
}

/**
 * Compute serialized storage footprint in bytes for a JSON-serializable object.
 */
export function byteSize(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}
