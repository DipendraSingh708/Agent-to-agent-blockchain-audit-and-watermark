import { createPublicKey } from 'node:crypto';
import { sha256Hex, signPayload, verifyPayloadSignature } from './crypto.mjs';

export const TERMINAL_OUTCOMES = new Set(['completed', 'failed', 'cancelled']);

/**
 * Create a dual-signed task acceptance receipt signed by both supplier and carrier.
 */
export function createAcceptanceReceipt({
  taskId,
  parentQuoteId,
  packageId,
  acceptedAt,
  deadlineAt,
  supplierId,
  carrierId,
  supplierPrivateKeyPem,
  carrierPrivateKeyPem,
}) {
  const payload = {
    receiptType: 'TASK_ACCEPTANCE',
    taskId,
    parentQuoteId,
    packageId,
    acceptedAt,
    deadlineAt,
    supplierId,
    carrierId,
  };

  return {
    payload,
    receiptHash: sha256Hex(payload),
    signatures: {
      [supplierId]: signPayload(payload, supplierPrivateKeyPem),
      [carrierId]: signPayload(payload, carrierPrivateKeyPem),
    },
  };
}

/**
 * Verify both party signatures on a task acceptance receipt.
 */
export function verifyAcceptanceReceipt(receipt, keyRegistry) {
  const errors = [];
  if (!receipt || !receipt.payload || receipt.payload.receiptType !== 'TASK_ACCEPTANCE') {
    return { valid: false, errors: ['Missing or invalid TASK_ACCEPTANCE payload'] };
  }

  const { supplierId, carrierId, acceptedAt, deadlineAt, taskId, packageId } = receipt.payload;
  const sigs = receipt.signatures ?? {};
  if (![supplierId, carrierId, taskId, packageId].every(id => typeof id === 'string' && id.trim()) ||
      supplierId === carrierId) errors.push('Task, package and distinct parties are required');
  if (typeof acceptedAt !== 'string' || typeof deadlineAt !== 'string' ||
      !(Date.parse(acceptedAt) <= Date.parse(deadlineAt))) errors.push('Invalid acceptance or deadline');
  if (receipt.receiptHash !== sha256Hex(receipt.payload)) errors.push('Invalid acceptance hash');

  for (const partyId of [supplierId, carrierId]) {
    const pubKey = keyRegistry.get(partyId);
    if (!pubKey) {
      errors.push(`Unknown public key for party ${partyId}`);
      continue;
    }
    if (!verifyPayloadSignature(receipt.payload, sigs[partyId], pubKey)) {
      errors.push(`Invalid acceptance signature for ${partyId}`);
    }
  }
  // Distinct role labels alone are insufficient. Compare the decoded keys so
  // equivalent PEM encodings cannot count as independent signatures.
  if (!errors.length && createPublicKey(keyRegistry.get(supplierId)).equals(createPublicKey(keyRegistry.get(carrierId)))) {
    errors.push('Supplier and carrier must use distinct signing keys');
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Create a signed task outcome receipt (completed, failed, or cancelled).
 * Private business details remain off-chain via resultHash.
 */
export function createOutcomeReceipt({
  taskId,
  packageId,
  outcomeType,
  occurredAt,
  resultDetails,
  recordedBy,
  signerPrivateKeyPem,
  receivedByReviewerAt = occurredAt,
}) {
  if (!TERMINAL_OUTCOMES.has(outcomeType)) {
    throw new Error(`Unsupported outcomeType: ${outcomeType}`);
  }

  const payload = {
    receiptType: 'TASK_OUTCOME',
    taskId,
    packageId,
    outcomeType,
    occurredAt,
    resultHash: sha256Hex(resultDetails ?? { taskId, packageId, outcomeType, occurredAt }),
    recordedBy,
  };

  return {
    payload,
    receiptHash: sha256Hex(payload),
    signature: signPayload(payload, signerPrivateKeyPem),
    receivedByReviewerAt,
  };
}

/**
 * Verify a signed outcome receipt against the key registry.
 */
export function verifyOutcomeReceipt(receipt, keyRegistry) {
  const errors = [];
  if (!receipt || !receipt.payload || receipt.payload.receiptType !== 'TASK_OUTCOME') {
    return { valid: false, errors: ['Missing or invalid TASK_OUTCOME payload'] };
  }

  const { recordedBy, outcomeType } = receipt.payload;
  if (!TERMINAL_OUTCOMES.has(outcomeType)) errors.push('Unknown outcome type');
  if (receipt.receiptHash !== sha256Hex(receipt.payload)) errors.push('Invalid outcome hash');
  const pubKey = keyRegistry.get(recordedBy);
  if (!pubKey) {
    errors.push(`Unknown public key for party ${recordedBy}`);
  } else if (!verifyPayloadSignature(receipt.payload, receipt.signature, pubKey)) {
    errors.push(`Invalid outcome signature from ${recordedBy}`);
  }

  return { valid: errors.length === 0, errors };
}
