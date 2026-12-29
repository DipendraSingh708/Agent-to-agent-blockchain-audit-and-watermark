import {
  keccakHash,
  idToBytes32,
  signJcsPayload,
  verifyJcsSignature,
} from './jcs-keccak.mjs';

export const ChainStatus = Object.freeze({
  CHAIN_PENDING: 'CHAIN_PENDING',
  CHAIN_COMPLETE: 'CHAIN_COMPLETE',
  CHAIN_COMPLETE_POLICY_WAIVED: 'CHAIN_COMPLETE_POLICY_WAIVED',
  CHAIN_RECOVERED_SINGLE_PARTY: 'CHAIN_RECOVERED_SINGLE_PARTY',
  CHAIN_UNRESOLVED_AT_DEADLINE: 'CHAIN_UNRESOLVED_AT_DEADLINE',
  CHAIN_CONFIRMED_LATE: 'CHAIN_CONFIRMED_LATE',
  CHAIN_CONFLICTING_OUTCOMES: 'CHAIN_CONFLICTING_OUTCOMES',
  CHAIN_FAILED_OR_CANCELLED: 'CHAIN_FAILED_OR_CANCELLED',
  CHAIN_INVALID_EVIDENCE: 'CHAIN_INVALID_EVIDENCE',
});

export const OUTCOME_CODE_MAP = Object.freeze({
  completed: 1,
  failed: 2,
  cancelled: 3,
});

export function createPolicyRule({
  itemCategory = 'standard',
  goodsReceiptRequired = true,
  twoWayMatch = false,
  cancelAllowed = true,
}) {
  const rule = {
    itemCategory,
    goodsReceiptRequired: Boolean(goodsReceiptRequired),
    twoWayMatch: Boolean(twoWayMatch),
    cancelAllowed: Boolean(cancelAllowed),
  };
  return {
    rule,
    policyRuleHash: keccakHash(rule),
  };
}

export function createCrossSignedAcceptance({
  taskId,
  parentTaskId = null,
  grantId,
  caseOrChainId,
  acceptedAt,
  deadlineAt,
  policyRule,
  requesterId,
  providerId,
  requesterPrivateKeyPem,
  providerPrivateKeyPem,
}) {
  const payload = {
    receiptType: 'TASK_ACCEPTANCE_V2',
    taskId,
    parentTaskId,
    grantId,
    caseOrChainId,
    acceptedAt,
    deadlineAt,
    policyRuleHash: keccakHash(policyRule),
    requesterId,
    providerId,
  };

  return {
    payload,
    acceptanceHash: keccakHash(payload),
    signatures: {
      [requesterId]: signJcsPayload(payload, requesterPrivateKeyPem),
      [providerId]: signJcsPayload(payload, providerPrivateKeyPem),
    },
  };
}

export function verifyCrossSignedAcceptance(receipt, keyRegistry) {
  const errors = [];
  if (!receipt?.payload || receipt.payload.receiptType !== 'TASK_ACCEPTANCE_V2') {
    return { valid: false, errors: ['Invalid TASK_ACCEPTANCE_V2 payload'] };
  }
  const { requesterId, providerId } = receipt.payload;
  if (!requesterId || !providerId || requesterId === providerId ||
      keyRegistry.get(requesterId) === keyRegistry.get(providerId) ||
      receipt.acceptanceHash !== keccakHash(receipt.payload)) {
    errors.push('Invalid parties or acceptance commitment');
  }
  for (const partyId of [requesterId, providerId]) {
    const pub = keyRegistry.get(partyId);
    if (!pub || !verifyJcsSignature(receipt.payload, receipt.signatures?.[partyId], pub)) {
      errors.push(`Invalid acceptance signature for ${partyId}`);
    }
  }
  return { valid: errors.length === 0, errors };
}

// Sign the full report, but anchor only the facts that both parties must agree on.
function outcomeCommitment({ recordedBy, ...facts }) {
  return keccakHash(facts);
}

export function createSignedOutcomeV2({
  acceptanceHash,
  taskId,
  parentTaskId = null,
  caseOrChainId,
  outcomeType, // 'completed' | 'failed' | 'cancelled'
  occurredAt,
  resultDetails,
  recordedBy,
  signerPrivateKeyPem,
  receivedByReviewerAt = occurredAt,
}) {
  if (!(outcomeType in OUTCOME_CODE_MAP)) {
    throw new Error(`Unsupported outcomeType: ${outcomeType}`);
  }
  if (!/^0x[0-9a-f]{64}$/.test(acceptanceHash)) throw new Error('Missing acceptance commitment');
  const payload = {
    receiptType: 'TASK_OUTCOME_V2',
    acceptanceHash,
    taskId,
    parentTaskId,
    caseOrChainId,
    outcomeType,
    occurredAt,
    resultHash: keccakHash(resultDetails ?? { taskId, outcomeType, occurredAt }),
    recordedBy,
  };
  return {
    payload,
    outcomeHash: outcomeCommitment(payload),
    outcomeCode: OUTCOME_CODE_MAP[outcomeType],
    signature: signJcsPayload(payload, signerPrivateKeyPem),
    receivedByReviewerAt,
  };
}

export function verifySignedOutcomeV2(receipt, keyRegistry) {
  if (!receipt?.payload || receipt.payload.receiptType !== 'TASK_OUTCOME_V2') {
    return { valid: false, errors: ['Invalid TASK_OUTCOME_V2 payload'] };
  }
  const { outcomeType, acceptanceHash } = receipt.payload;
  if (!Object.hasOwn(OUTCOME_CODE_MAP, outcomeType) ||
      receipt.outcomeCode !== OUTCOME_CODE_MAP[outcomeType] ||
      !/^0x[0-9a-f]{64}$/.test(acceptanceHash) ||
      receipt.outcomeHash !== outcomeCommitment(receipt.payload)) {
    return { valid: false, errors: ['Invalid outcome commitment'] };
  }
  const pub = keyRegistry.get(receipt.payload.recordedBy);
  if (!pub || !verifyJcsSignature(receipt.payload, receipt.signature, pub)) {
    return { valid: false, errors: [`Invalid outcome signature for ${receipt.payload.recordedBy}`] };
  }
  return { valid: true, errors: [] };
}

/**
 * Anchor acceptance hash + deadline + policyRuleHash on AuditAnchorContract.sol.
 */
export async function anchorAcceptanceOnChain(auditContract, signer, acceptanceReceipt, reporters) {
  const p = acceptanceReceipt.payload;
  const taskIdHash = idToBytes32(p.taskId);
  const parentTaskIdHash = p.parentTaskId ? idToBytes32(p.parentTaskId) : '0x' + '00'.repeat(32);
  const grantIdB32 = idToBytes32(p.grantId);
  const deadlineSec = Math.floor(Date.parse(p.deadlineAt) / 1000);

  const tx = await auditContract.connect(signer).anchorAcceptance(
    taskIdHash,
    parentTaskIdHash,
    grantIdB32,
    keccakHash(p),
    p.policyRuleHash,
    BigInt(deadlineSec),
    ...reporters
  );
  return await tx.wait();
}

/**
 * Anchor signed outcome hash + code on AuditAnchorContract.sol.
 */
export async function anchorOutcomeOnChain(auditContract, signer, outcomeReceipt) {
  const taskIdHash = idToBytes32(outcomeReceipt.payload.taskId);
  const tx = await auditContract.connect(signer).anchorOutcome(
    taskIdHash,
    outcomeCommitment(outcomeReceipt.payload),
    OUTCOME_CODE_MAP[outcomeReceipt.payload.outcomeType]
  );
  return await tx.wait();
}

/**
 * Evaluate a single hop (accepting optional on-chain AuditAnchorContract verification and policy rules).
 */
export async function evaluateSingleHop({
  acceptanceReceipts = [],
  outcomeReceipts = [],
  policyRule = { goodsReceiptRequired: true, twoWayMatch: false, cancelAllowed: true },
  keyRegistry,
  evaluationTime,
  auditContract = null,
  chainId, parentTaskId, reviewerTimes,
}) {
  const invalid = (reason) => ({ status: ChainStatus.CHAIN_INVALID_EVIDENCE, reason });
  const evalMs = Date.parse(evaluationTime);
  if (!Number.isFinite(evalMs)) return invalid('Invalid evaluation time');
  const validAcc = acceptanceReceipts.filter((r) => verifyCrossSignedAcceptance(r, keyRegistry).valid);

  if (validAcc.length === 0) {
    return { status: ChainStatus.CHAIN_INVALID_EVIDENCE, reason: 'No valid dual-signed acceptance' };
  }

  const base = validAcc[0].payload;
  const deadlineMs = Date.parse(base.deadlineAt);
  const acceptedMs = Date.parse(base.acceptedAt);
  if (!base.taskId || !base.caseOrChainId || !base.grantId ||
      !(acceptedMs <= deadlineMs && acceptedMs <= evalMs) ||
      validAcc.some(r => r.acceptanceHash !== validAcc[0].acceptanceHash)) {
    return invalid('Inconsistent acceptance or timestamps');
  }
  if ((chainId !== undefined && chainId !== base.caseOrChainId) ||
      (parentTaskId !== undefined && parentTaskId !== base.parentTaskId)) {
    return invalid('Chain or parent mismatch');
  }
  const expectedPolicyHash = keccakHash(policyRule);
  if (base.policyRuleHash !== expectedPolicyHash) {
    return { status: ChainStatus.CHAIN_INVALID_EVIDENCE, taskId: base.taskId, reason: 'Policy rule hash mismatch' };
  }

  // Optional on-chain commitment verification
  let onChain;
  if (auditContract) {
    onChain = await auditContract.getTaskCommitment(idToBytes32(base.taskId));
    if (!onChain.acceptanceAnchored || onChain.acceptanceHash !== validAcc[0].acceptanceHash ||
        onChain.grantId !== idToBytes32(base.grantId) || onChain.policyRuleHash !== expectedPolicyHash ||
        Number(onChain.deadlineAt) !== Math.floor(deadlineMs / 1000) ||
        onChain.parentTaskIdHash !== (base.parentTaskId ? idToBytes32(base.parentTaskId) : '0x' + '00'.repeat(32))) {
      return {
        status: ChainStatus.CHAIN_INVALID_EVIDENCE,
        taskId: base.taskId,
        reason: 'Off-chain acceptance does not match on-chain commitment',
      };
    }
    if (Number(onChain.outcomeCode) === 4) {
      return {
        status: ChainStatus.CHAIN_CONFLICTING_OUTCOMES,
        taskId: base.taskId,
        reason: 'On-chain conflict detected on AuditAnchorContract',
      };
    }
  }

  const authorized = new Set([base.requesterId, base.providerId]);
  const visibleOutcomes = [];
  for (const r of outcomeReceipts) {
    if (!verifySignedOutcomeV2(r, keyRegistry).valid) return invalid('Invalid outcome receipt');
    const p = r.payload;
    if (p.taskId !== base.taskId || p.caseOrChainId !== base.caseOrChainId ||
        p.parentTaskId !== base.parentTaskId || p.acceptanceHash !== validAcc[0].acceptanceHash ||
        !authorized.has(p.recordedBy)) return invalid('Outcome does not match accepted task');
    // A live reviewer supplies its own arrival log. Only offline replays use fixture times.
    const received = reviewerTimes ? reviewerTimes.get(r.signature) : r.receivedByReviewerAt;
    if (reviewerTimes && received === undefined) continue;
    const recvMs = Date.parse(received);
    const occurredMs = Date.parse(p.occurredAt);
    if (!(acceptedMs <= occurredMs && occurredMs <= recvMs)) return invalid('Invalid outcome chronology');
    if (recvMs <= evalMs) {
      visibleOutcomes.push({ receipt: r, recvMs, onTime: recvMs <= deadlineMs });
    }
  }

  if (visibleOutcomes.length === 0) {
    return {
      status: evalMs >= deadlineMs ? ChainStatus.CHAIN_UNRESOLVED_AT_DEADLINE : ChainStatus.CHAIN_PENDING,
      taskId: base.taskId,
      parentTaskId: base.parentTaskId,
      reason: evalMs >= deadlineMs ? 'Missing outcome at deadline' : 'Pending before deadline',
    };
  }

  const first = visibleOutcomes[0].receipt.payload;
  const hasConflict = visibleOutcomes.some(
    ({ receipt }) =>
      receipt.payload.outcomeType !== first.outcomeType ||
      receipt.payload.occurredAt !== first.occurredAt ||
      receipt.payload.resultHash !== first.resultHash
  );
  if (hasConflict) {
    return {
      status: ChainStatus.CHAIN_CONFLICTING_OUTCOMES,
      taskId: base.taskId,
      parentTaskId: base.parentTaskId,
      reason: 'Conflicting signed outcomes across parties',
    };
  }

  const report = visibleOutcomes[0].receipt;
  if (onChain?.outcomeAnchored && (onChain.outcomeHash !== report.outcomeHash ||
      Number(onChain.outcomeCode) !== report.outcomeCode)) return invalid('Anchored outcome mismatch');
  if (first.outcomeType === 'cancelled' && policyRule.cancelAllowed === false) return invalid('Cancellation prohibited');
  const anyOnTime = visibleOutcomes.some((v) => v.onTime);
  if (anyOnTime && (first.outcomeType === 'failed' || first.outcomeType === 'cancelled')) {
    return {
      status: ChainStatus.CHAIN_FAILED_OR_CANCELLED,
      taskId: base.taskId,
      parentTaskId: base.parentTaskId,
      outcomeType: first.outcomeType,
      reason: `Explicit signed ${first.outcomeType} closure`,
    };
  }

  if (!anyOnTime) {
    return {
      status: ChainStatus.CHAIN_CONFIRMED_LATE,
      taskId: base.taskId,
      parentTaskId: base.parentTaskId,
      reason: 'Outcome received after deadline',
    };
  }

  const presentParties = [...new Set(visibleOutcomes.map((v) => v.receipt.payload.recordedBy))];
  const missingParties = [...authorized].filter((p) => !presentParties.includes(p));

  if (policyRule.goodsReceiptRequired === false && policyRule.twoWayMatch === true) {
    return {
      status: ChainStatus.CHAIN_COMPLETE_POLICY_WAIVED,
      taskId: base.taskId,
      parentTaskId: base.parentTaskId,
      presentParties,
      missingParties,
      reason: '2-way match policy waives Goods Receipt; invoice/completion confirmed',
    };
  }

  if (missingParties.length > 0) {
    return {
      status: ChainStatus.CHAIN_RECOVERED_SINGLE_PARTY,
      taskId: base.taskId,
      parentTaskId: base.parentTaskId,
      presentParties,
      missingParties,
      reason: `Recovered via ${presentParties.join(', ')}; omitted by ${missingParties.join(', ')}`,
    };
  }

  return {
    status: ChainStatus.CHAIN_COMPLETE,
    taskId: base.taskId,
    parentTaskId: base.parentTaskId,
    presentParties,
    missingParties: [],
    reason: 'Both parties confirmed on time',
  };
}

/**
 * Evaluate an ordered multi-hop delegated chain and pinpoint the first broken/problem hop.
 */
export async function evaluateMultiHopChain({
  chainId,
  hops,
  keyRegistry,
  evaluationTime,
  auditContract = null,
  expectedTaskIds, reviewerTimes,
}) {
  const hopResults = [];
  const seen = new Set();
  const invalid = (i, reason) => ({
    chainId, chainStatus: ChainStatus.CHAIN_INVALID_EVIDENCE, brokenAtHop: i,
    brokenHopName: hops?.[i]?.hopName ?? null, hopResults, reason,
  });
  if (!chainId || !Array.isArray(hops) || !hops.length) return invalid(null, 'Missing chain or hops');
  if (expectedTaskIds && expectedTaskIds.length !== hops.length) {
    return invalid(Math.min(expectedTaskIds.length, hops.length), 'Task inventory length mismatch');
  }
  for (let i = 0; i < hops.length; i += 1) {
    const hop = hops[i];
    const parentTaskId = i ? hopResults[i - 1].taskId : null;
    if (!hop || (hop.expectedParentTaskId !== undefined && hop.expectedParentTaskId !== parentTaskId)) {
      return invalid(i, 'Incorrect parent reference');
    }
    const res = await evaluateSingleHop({
      chainId, parentTaskId, reviewerTimes,
      acceptanceReceipts: hop.acceptanceReceipts,
      outcomeReceipts: hop.outcomeReceipts,
      policyRule: hop.policyRule,
      keyRegistry,
      evaluationTime,
      auditContract,
    });
    if (res.status === ChainStatus.CHAIN_INVALID_EVIDENCE) return invalid(i, res.reason);
    if (seen.has(res.taskId) || (expectedTaskIds && expectedTaskIds[i] !== res.taskId)) {
      return invalid(i, 'Repeated or unexpected task');
    }
    seen.add(res.taskId);
    hopResults.push({ hopIndex: i, hopName: hop.hopName, ...res });
  }

  const problemHop = hopResults.find((h) =>
    [
      ChainStatus.CHAIN_INVALID_EVIDENCE,
      ChainStatus.CHAIN_CONFLICTING_OUTCOMES,
      ChainStatus.CHAIN_UNRESOLVED_AT_DEADLINE,
      ChainStatus.CHAIN_CONFIRMED_LATE,
    ].includes(h.status)
  );
  if (problemHop) {
    return {
      chainId,
      chainStatus: problemHop.status,
      brokenAtHop: problemHop.hopIndex,
      brokenHopName: problemHop.hopName,
      hopResults,
      reason: `Hop ${problemHop.hopIndex} (${problemHop.hopName}): ${problemHop.reason}`,
    };
  }

  if (hopResults.some(h => h.status === ChainStatus.CHAIN_PENDING)) {
    return { chainId, chainStatus: ChainStatus.CHAIN_PENDING, brokenAtHop: null,
      brokenHopName: null, hopResults, reason: 'Awaiting outcome before deadline' };
  }

  const cancelledHop = hopResults.find((h) => h.status === ChainStatus.CHAIN_FAILED_OR_CANCELLED);
  if (cancelledHop) {
    return {
      chainId,
      chainStatus: ChainStatus.CHAIN_FAILED_OR_CANCELLED,
      brokenAtHop: null,
      brokenHopName: null,
      closureHop: cancelledHop.hopIndex,
      hopResults,
      reason: cancelledHop.reason,
    };
  }

  const recoveredHop = hopResults.find((h) => h.status === ChainStatus.CHAIN_RECOVERED_SINGLE_PARTY);
  if (recoveredHop) {
    return {
      chainId,
      chainStatus: ChainStatus.CHAIN_RECOVERED_SINGLE_PARTY,
      brokenAtHop: null,
      brokenHopName: null,
      hopResults,
      reason: `Recovered single-party omission at hop ${recoveredHop.hopIndex} (${recoveredHop.hopName})`,
    };
  }

  const waivedHop = hopResults.find((h) => h.status === ChainStatus.CHAIN_COMPLETE_POLICY_WAIVED);
  if (waivedHop) {
    return {
      chainId,
      chainStatus: ChainStatus.CHAIN_COMPLETE_POLICY_WAIVED,
      brokenAtHop: null,
      brokenHopName: null,
      hopResults,
      reason: waivedHop.reason,
    };
  }

  return {
    chainId,
    chainStatus: ChainStatus.CHAIN_COMPLETE,
    brokenAtHop: null,
    brokenHopName: null,
    hopResults,
    reason: 'All delegated hops accounted for on time',
  };
}
