import test from 'node:test';
import assert from 'node:assert/strict';

import { createEvmEnvironment } from '../lib/evm-client.mjs';
import {
  keccakHash,
  idToBytes32,
  buildMerkleTree,
  verifyMerkleProof,
  generatePartyKeyPair,
} from '../lib/jcs-keccak.mjs';
import { ScA2aGateway, verifyToolScopeOK } from '../lib/gateway.mjs';
import {
  ChainStatus,
  createPolicyRule,
  createCrossSignedAcceptance,
  createSignedOutcomeV2,
  anchorAcceptanceOnChain,
  anchorOutcomeOnChain,
  evaluateMultiHopChain,
} from '../lib/completeness-checker.mjs';
import { evaluateBpiNaiveMissingGr, evaluateBpiPolicyAware } from '../lib/baselines-v2.mjs';

function buildProcurementFixture() {
  const agentCard = { name: 'SupplierQuoteAgent', org: 'CompanyB', version: '1.0' };
  const capabilityManifest = { capability: 'quote-delivery', mode: 'A2A-v1' };
  const inputSchema = {
    type: 'object',
    required: ['partId', 'quantity', 'deliveryRegion', 'requiredDate'],
    properties: {
      partId: { type: 'string' },
      quantity: { type: 'number' },
      deliveryRegion: { type: 'string' },
      requiredDate: { type: 'string' },
    },
  };
  const outputSchema = {
    type: 'object',
    required: ['partId', 'unitPrice', 'totalPrice', 'estimatedDeliveryDate'],
    properties: {
      partId: { type: 'string' },
      unitPrice: { type: 'number' },
      totalPrice: { type: 'number' },
      estimatedDeliveryDate: { type: 'string' },
    },
  };
  const toolScopeManifest = {
    tools: {
      inventory_api: ['read'],
      pricing_api: ['read', 'quote'],
      logistics_api: ['estimate'],
    },
  };
  const runtimeManifest = {
    imageDigest: 'sha256:abc123',
    tools: {
      inventory_api: ['read'],
      pricing_api: ['quote'],
      logistics_api: ['estimate'],
    },
  };
  const policyManifest = {
    allowedInputFields: ['partId', 'quantity', 'deliveryRegion', 'requiredDate'],
    inputSchema,
    outputSchema,
    toolScopeManifest,
    delegationBudget: 2,
    revocationMode: 'sync',
  };

  return {
    agentCard,
    capabilityManifest,
    inputSchema,
    outputSchema,
    toolScopeManifest,
    runtimeManifest,
    policyManifest,
  };
}

test('Algorithm 1: rejects over-scoped runtime manifest and registers valid capability on-chain', async () => {
  const env = await createEvmEnvironment();
  try {
    const f = buildProcurementFixture();
    const gw = new ScA2aGateway({
      registry: env.contracts.registry,
      grantContract: env.contracts.grantContract,
      auditContract: env.contracts.auditContract,
      signer: env.signers.owner,
    });

    const badRuntime = { tools: { customerCRMAPI: ['read_all'] } };
    assert.equal(verifyToolScopeOK(badRuntime, f.toolScopeManifest), false);
    await assert.rejects(
      gw.registerCapability({
        agentId: 'B.SupplierQuoteAgent',
        capabilityId: 'quote-delivery',
        ...f,
        runtimeManifest: badRuntime,
      }),
      /ToolScopeOK failed/
    );

    const { record } = await gw.registerCapability({
      agentId: 'B.SupplierQuoteAgent',
      capabilityId: 'quote-delivery',
      ...f,
    });
    assert.equal(record.hR, keccakHash(f.runtimeManifest));
    assert.equal(
      await env.contracts.registry.isCapabilityActive(
        idToBytes32('B.SupplierQuoteAgent'),
        idToBytes32('quote-delivery')
      ),
      true
    );
  } finally {
    await env.close();
  }
});

test('Algorithm 2 & 3: enforces grant commitments, child depth, cascading revocation, and Merkle proofs', async () => {
  const env = await createEvmEnvironment();
  try {
    const f = buildProcurementFixture();
    const gw = new ScA2aGateway({
      registry: env.contracts.registry,
      grantContract: env.contracts.grantContract,
      auditContract: env.contracts.auditContract,
      signer: env.signers.owner,
      freshnessMode: 'sync',
    });

    await gw.registerCapability({
      agentId: 'B.SupplierQuoteAgent',
      capabilityId: 'quote-delivery',
      ...f,
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const rootExpires = nowSec + 3600;
    const { grant: rootGrant } = await gw.issueSessionGrant({
      grantId: 'grant-root-1',
      requesterAgentId: 'A.ProcurementAgent',
      providerAgentId: 'B.SupplierQuoteAgent',
      task: { partId: 'BAT-3302', quantity: 5000 },
      capabilityId: 'quote-delivery',
      runtimeManifest: f.runtimeManifest,
      policyManifest: f.policyManifest,
      remainingDelegationDepth: 2,
      expiresAtSec: rootExpires,
    });

    // Reject child grant if remainingDelegationDepth >= parent (Algorithm 2 line 22)
    await assert.rejects(
      gw.issueSessionGrant({
        grantId: 'grant-child-bad-depth',
        requesterAgentId: 'B.SupplierQuoteAgent',
        providerAgentId: 'B.SupplierQuoteAgent',
        task: { subtask: 'logistics' },
        capabilityId: 'quote-delivery',
        runtimeManifest: f.runtimeManifest,
        policyManifest: f.policyManifest,
        remainingDelegationDepth: 2,
        parentGrantId: 'grant-root-1',
        expiresAtSec: rootExpires - 60,
      })
    );

    // Valid child grant with d_rem = 1 < 2
    const { grant: childGrant } = await gw.issueSessionGrant({
      grantId: 'grant-child-1',
      requesterAgentId: 'B.SupplierQuoteAgent',
      providerAgentId: 'B.SupplierQuoteAgent',
      task: { subtask: 'logistics' },
      capabilityId: 'quote-delivery',
      runtimeManifest: f.runtimeManifest,
      policyManifest: f.policyManifest,
      remainingDelegationDepth: 1,
      parentGrantId: 'grant-root-1',
      expiresAtSec: rootExpires - 60,
    });

    // Algorithm 3: Valid input allowed
    const allowRes = await gw.enforceEvent({
      grantId: 'grant-root-1',
      eventType: 'input',
      payload: {
        partId: 'BAT-3302',
        quantity: 5000,
        deliveryRegion: 'KR-Seoul',
        requiredDate: '2026-06-30',
      },
      nowEpochSec: nowSec + 5,
    });
    assert.equal(allowRes.decision, 'ALLOW');

    // Algorithm 3: Disallowed private field blocked
    const blockFieldRes = await gw.enforceEvent({
      grantId: 'grant-root-1',
      eventType: 'input',
      payload: {
        partId: 'BAT-3302',
        quantity: 5000,
        deliveryRegion: 'KR-Seoul',
        requiredDate: '2026-06-30',
        internalBudget: 99999,
      },
      nowEpochSec: nowSec + 6,
    });
    assert.equal(blockFieldRes.decision, 'BLOCK');
    assert.match(blockFieldRes.reason, /disallowed_fields:internalBudget/);

    // Algorithm 3: Unauthorized tool blocked
    const blockToolRes = await gw.enforceEvent({
      grantId: 'grant-root-1',
      eventType: 'tool',
      payload: { toolId: 'customerCRMAPI' },
      nowEpochSec: nowSec + 7,
    });
    assert.equal(blockToolRes.decision, 'BLOCK');
    assert.match(blockToolRes.reason, /unauthorized_tool:customerCRMAPI/);

    // Algorithm 3: Anchor Merkle audit root and verify proof
    const anchor = await gw.anchorAuditBatch({
      anchorId: 'anchor-1',
      grantId: 'grant-root-1',
      sessionId: 'sess-1',
      task: { partId: 'BAT-3302' },
    });
    const onChainAnchor = await env.contracts.auditContract.getAnchor(anchor.anchorIdB32);
    assert.equal(onChainAnchor.auditRoot, anchor.auditRoot);

    const log = gw.evidenceLogs.get('grant-root-1');
    const proof = anchor.tree.getProof(1);
    assert.equal(
      verifyMerkleProof({
        grantIdBytes32: rootGrant.grantIdB32,
        seq: 2,
        eventHash: log[1].eventHash,
        proof,
        expectedRoot: anchor.auditRoot,
      }),
      true
    );

    // Cascading parent revocation invalidates child grant
    await gw.revokeGrant('grant-root-1');
    assert.equal(await env.contracts.grantContract.isGrantActive(childGrant.grantIdB32), false);
    const afterRevoke = await gw.enforceEvent({
      grantId: 'grant-child-1',
      eventType: 'tool',
      payload: { toolId: 'logistics_api' },
      nowEpochSec: nowSec + 10,
    });
    assert.equal(afterRevoke.decision, 'BLOCK');
  } finally {
    await env.close();
  }
});

test('Extension: on-chain acceptance/outcome anchoring detects silent omission, recovery, and conflict', async () => {
  const env = await createEvmEnvironment();
  try {
    const f = buildProcurementFixture();
    const gw = new ScA2aGateway({
      registry: env.contracts.registry,
      grantContract: env.contracts.grantContract,
      auditContract: env.contracts.auditContract,
      signer: env.signers.owner,
    });

    await gw.registerCapability({
      agentId: 'B.SupplierQuoteAgent',
      capabilityId: 'quote-delivery',
      ...f,
    });

    const nowSec = Math.floor(Date.now() / 1000);
    await gw.issueSessionGrant({
      grantId: 'grant-p2p-chain-1',
      requesterAgentId: 'BuyerOrg',
      providerAgentId: 'B.SupplierQuoteAgent',
      task: { po: 'purchase_order:1' },
      capabilityId: 'quote-delivery',
      runtimeManifest: f.runtimeManifest,
      policyManifest: f.policyManifest,
      remainingDelegationDepth: 3,
      expiresAtSec: nowSec + 7200,
    });

    const buyerKeys = generatePartyKeyPair('buyer');
    const supplierKeys = generatePartyKeyPair('supplier');
    const vendorKeys = generatePartyKeyPair('vendor');
    const keyRegistry = new Map([
      ['buyer', buyerKeys.publicKeyPem],
      ['supplier', supplierKeys.publicKeyPem],
      ['vendor', vendorKeys.publicKeyPem],
    ]);

    const { rule: policyRule } = createPolicyRule({ goodsReceiptRequired: true, twoWayMatch: false });
    const acceptedAt = new Date(nowSec * 1000).toISOString();
    const deadlineAt = new Date((nowSec + 3600) * 1000).toISOString();

    const accHop0 = createCrossSignedAcceptance({
      taskId: 'hop0-pr-3',
      parentTaskId: null,
      grantId: 'grant-p2p-chain-1',
      caseOrChainId: 'p2p-purchase_order-1',
      acceptedAt,
      deadlineAt,
      policyRule,
      requesterId: 'buyer',
      providerId: 'supplier',
      requesterPrivateKeyPem: buyerKeys.privateKeyPem,
      providerPrivateKeyPem: supplierKeys.privateKeyPem,
    });

    const accHop1 = createCrossSignedAcceptance({
      taskId: 'hop1-po-1',
      parentTaskId: 'hop0-pr-3',
      grantId: 'grant-p2p-chain-1',
      caseOrChainId: 'p2p-purchase_order-1',
      acceptedAt,
      deadlineAt,
      policyRule,
      requesterId: 'supplier',
      providerId: 'vendor',
      requesterPrivateKeyPem: supplierKeys.privateKeyPem,
      providerPrivateKeyPem: vendorKeys.privateKeyPem,
    });

    await assert.rejects(anchorAcceptanceOnChain(env.contracts.auditContract, env.signers.carrier, accHop0));
    await anchorAcceptanceOnChain(env.contracts.auditContract, env.signers.owner, accHop0,
      [await env.signers.owner.getAddress(), await env.signers.supplier.getAddress()]);
    await anchorAcceptanceOnChain(env.contracts.auditContract, env.signers.owner, accHop1,
      [await env.signers.supplier.getAddress(), await env.signers.carrier.getAddress()]);

    const outHop0Buyer = createSignedOutcomeV2({
      acceptanceHash: accHop0.acceptanceHash,
      taskId: 'hop0-pr-3',
      parentTaskId: null,
      caseOrChainId: 'p2p-purchase_order-1',
      outcomeType: 'completed',
      occurredAt: acceptedAt,
      resultDetails: { approved: true },
      recordedBy: 'buyer',
      signerPrivateKeyPem: buyerKeys.privateKeyPem,
    });
    const outHop0Supplier = createSignedOutcomeV2({
      acceptanceHash: accHop0.acceptanceHash,
      taskId: 'hop0-pr-3',
      parentTaskId: null,
      caseOrChainId: 'p2p-purchase_order-1',
      outcomeType: 'completed',
      occurredAt: acceptedAt,
      resultDetails: { approved: true },
      recordedBy: 'supplier',
      signerPrivateKeyPem: supplierKeys.privateKeyPem,
    });
    await anchorOutcomeOnChain(env.contracts.auditContract, env.signers.owner, outHop0Buyer);

    assert.notEqual(outHop0Buyer.signature, outHop0Supplier.signature);
    assert.equal(outHop0Buyer.outcomeHash, outHop0Supplier.outcomeHash);
    await assert.rejects(anchorOutcomeOnChain(env.contracts.auditContract, env.signers.carrier, outHop0Supplier));
    await anchorOutcomeOnChain(env.contracts.auditContract, env.signers.supplier, outHop0Supplier);
    await anchorOutcomeOnChain(env.contracts.auditContract, env.signers.supplier, outHop0Supplier);
    const matched = await env.contracts.auditContract.getTaskCommitment(idToBytes32('hop0-pr-3'));
    assert.equal(Number(matched.outcomeCode), 1);
    assert.equal(matched.outcomeHash, outHop0Buyer.outcomeHash);

    const evaluateRoot = outcomeReceipts => evaluateMultiHopChain({
      chainId: accHop0.payload.caseOrChainId, keyRegistry, evaluationTime: deadlineAt,
      auditContract: env.contracts.auditContract, expectedTaskIds: [accHop0.payload.taskId],
      hops: [{ acceptanceReceipts: [accHop0], outcomeReceipts, policyRule }],
    });
    assert.equal((await evaluateRoot([outHop0Buyer, outHop0Supplier])).chainStatus, ChainStatus.CHAIN_COMPLETE);
    const different = createSignedOutcomeV2({
      ...outHop0Buyer.payload, resultDetails: { approved: false }, signerPrivateKeyPem: buyerKeys.privateKeyPem,
    });
    assert.equal((await evaluateRoot([different])).chainStatus, ChainStatus.CHAIN_INVALID_EVIDENCE);

    // Case A: Hop 1 has NO outcome by deadline -> checker pinpoints brokenAtHop = 1
    const unresolvedRes = await evaluateMultiHopChain({
      chainId: 'p2p-purchase_order-1',
      hops: [
        {
          hopName: 'PR Approval',
          expectedParentTaskId: null,
          acceptanceReceipts: [accHop0],
          outcomeReceipts: [outHop0Buyer, outHop0Supplier],
          policyRule,
        },
        {
          hopName: 'Vendor Delivery & GR',
          expectedParentTaskId: 'hop0-pr-3',
          acceptanceReceipts: [accHop1],
          outcomeReceipts: [],
          policyRule,
        },
      ],
      keyRegistry,
      evaluationTime: deadlineAt,
      auditContract: env.contracts.auditContract,
    });
    assert.equal(unresolvedRes.chainStatus, ChainStatus.CHAIN_UNRESOLVED_AT_DEADLINE);
    assert.equal(unresolvedRes.brokenAtHop, 1);

    // Case B: Conflicting outcome anchored on-chain -> contract flips outcomeCode to 4 (Conflicted)
    const outHop1Vendor = createSignedOutcomeV2({
      acceptanceHash: accHop1.acceptanceHash,
      taskId: 'hop1-po-1',
      parentTaskId: 'hop0-pr-3',
      caseOrChainId: 'p2p-purchase_order-1',
      outcomeType: 'completed',
      occurredAt: acceptedAt,
      resultDetails: { grCount: 4, amount: 4500 },
      recordedBy: 'vendor',
      signerPrivateKeyPem: vendorKeys.privateKeyPem,
    });
    const outHop1SupplierCancel = createSignedOutcomeV2({
      acceptanceHash: accHop1.acceptanceHash,
      taskId: 'hop1-po-1',
      parentTaskId: 'hop0-pr-3',
      caseOrChainId: 'p2p-purchase_order-1',
      outcomeType: 'cancelled',
      occurredAt: acceptedAt,
      resultDetails: { reason: 'disputed' },
      recordedBy: 'supplier',
      signerPrivateKeyPem: supplierKeys.privateKeyPem,
    });

    await anchorOutcomeOnChain(env.contracts.auditContract, env.signers.carrier, outHop1Vendor);
    await anchorOutcomeOnChain(env.contracts.auditContract, env.signers.supplier, outHop1SupplierCancel);

    const conflictCommitment = await env.contracts.auditContract.getTaskCommitment(idToBytes32('hop1-po-1'));
    assert.equal(Number(conflictCommitment.outcomeCode), 4);
  } finally {
    await env.close();
  }
});

test('BPI distinguishes policy exemptions, item deletions and receipt reversals', () => {
  // 2-way match (goodsReceiptRequired = false, grCount = 0)
  assert.equal(evaluateBpiNaiveMissingGr({ grCount: 0 }), 'FLAGGED_MISSING_GR');
  assert.equal(
    evaluateBpiPolicyAware({ goodsReceiptRequired: false, grCount: 0, cancelOrDeleteCount: 0 }),
    'POLICY_WAIVED_GR'
  );

  assert.equal(evaluateBpiPolicyAware({
    goodsReceiptRequired: true, grCount: 0, cancelOrDeleteCount: 1, itemDeleted: true,
  }), 'ITEM_DELETED');
  assert.equal(
    evaluateBpiPolicyAware({ goodsReceiptRequired: true, grCount: 0, cancelOrDeleteCount: 1 }),
    'REVIEW_RECEIPT_REVERSAL'
  );

  // Genuine incomplete PO item (goodsReceiptRequired = true, grCount = 0, cancelOrDeleteCount = 0)
  assert.equal(
    evaluateBpiPolicyAware({ goodsReceiptRequired: true, grCount: 0, cancelOrDeleteCount: 0 }),
    'UNRESOLVED_MISSING_GR'
  );
});
