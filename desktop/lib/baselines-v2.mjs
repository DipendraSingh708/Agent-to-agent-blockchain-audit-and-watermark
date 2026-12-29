import { ChainStatus, verifySignedOutcomeV2, evaluateMultiHopChain } from './completeness-checker.mjs';

// Local-log control only. It can observe inconsistent local entries, but has no
// deadline or cross-party information. This does not replicate the SC-A2A paper.
export function evaluateLocalLogs({ localLogsPerHop = [] }) {
  const conflict = localLogsPerHop.some(log => new Set(log.map(e => e.outcomeHash)).size > 1);
  return {
    detectedProblem: conflict,
    recoveredSingleParty: false,
    classification: conflict ? 'LOCAL_CONFLICT' :
      localLogsPerHop.some(log => log.length) ? 'LOCAL_ENTRY' : 'NO_LOCAL_ENTRY',
  };
}

/**
 * V2: SC-A2A + Signed Outcome Receipts (no acceptance anchor, no multi-hop parent linking, no policy waivers).
 */
export function evaluateScA2aWithReceiptsOnly({ outcomeReceipts = [], keyRegistry, evaluationTime }) {
  const evalMs = Date.parse(evaluationTime);
  const valid = [];
  for (const r of outcomeReceipts) {
    if (!verifySignedOutcomeV2(r, keyRegistry).valid) continue;
    const recvMs = Date.parse(r.receivedByReviewerAt ?? r.payload.occurredAt);
    if (recvMs <= evalMs) valid.push(r);
  }
  if (valid.length === 0) {
    return {
      detectedProblem: false,
      recoveredSingleParty: false,
      classification: 'NO_OUTCOME_UNCHECKED',
    };
  }
  const byTask = new Map();
  const conflict = valid.some(r => {
    const key = JSON.stringify([r.payload.caseOrChainId, r.payload.taskId]);
    const previous = byTask.get(key);
    byTask.set(key, r.outcomeHash);
    return previous !== undefined && previous !== r.outcomeHash;
  });
  return {
    detectedProblem: conflict,
    recoveredSingleParty: false,
    classification: conflict ? ChainStatus.CHAIN_CONFLICTING_OUTCOMES : 'OUTCOME_SIG_VALID',
  };
}

/**
 * V3: Prototype 2 Full Multi-Hop + Policy-Aware Completeness Checker.
 */
export async function evaluatePrototype2Full({ chainId, hops, keyRegistry, evaluationTime, expectedTaskIds, auditContract = null }) {
  const res = await evaluateMultiHopChain({
    chainId, expectedTaskIds,
    hops,
    keyRegistry,
    evaluationTime,
    auditContract,
  });

  const problemStatuses = new Set([
    ChainStatus.CHAIN_UNRESOLVED_AT_DEADLINE,
    ChainStatus.CHAIN_CONFIRMED_LATE,
    ChainStatus.CHAIN_CONFLICTING_OUTCOMES,
    ChainStatus.CHAIN_INVALID_EVIDENCE,
  ]);

  return {
    detectedProblem: problemStatuses.has(res.chainStatus),
    recoveredSingleParty: res.chainStatus === ChainStatus.CHAIN_RECOVERED_SINGLE_PARTY,
    classification: res.chainStatus,
    brokenAtHop: res.brokenAtHop,
    res,
  };
}

/**
 * Policy-Unaware Baseline for BPI 2019: naively flags any PO with gr_count === 0 as missing a Goods Receipt.
 */
export function evaluateBpiNaiveMissingGr({ grCount }) {
  return grCount === 0 ? 'FLAGGED_MISSING_GR' : 'COMPLIANT';
}

/**
 * Prototype 2 Policy-Aware Evaluator for BPI 2019: respects goods_receipt_required and explicit cancellations/deletions.
 */
export function evaluateBpiPolicyAware({ goodsReceiptRequired, grCount, cancelOrDeleteCount, itemDeleted }) {
  if (grCount > 0) return 'GR_RECORDED';
  if (!goodsReceiptRequired) return 'POLICY_WAIVED_GR';
  if (itemDeleted) return 'ITEM_DELETED';
  if (cancelOrDeleteCount > 0) return 'REVIEW_RECEIPT_REVERSAL';
  return 'UNRESOLVED_MISSING_GR';
}

export function jsonByteSize(obj) {
  return Buffer.byteLength(JSON.stringify(obj), 'utf8');
}
