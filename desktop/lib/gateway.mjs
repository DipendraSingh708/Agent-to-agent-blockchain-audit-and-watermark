import {
  keccakHash,
  idToBytes32,
  hashEvidenceEvent,
  buildMerkleTree,
} from './jcs-keccak.mjs';

/**
 * Algorithm 1 Eq. (20): ToolScopeOK(M_R, M_T)
 * Checks that every tool and scope requested by runtime manifest M_R is covered by M_T.
 */
export function verifyToolScopeOK(runtimeManifest, toolScopeManifest) {
  const allowedTools = toolScopeManifest?.tools ?? {};
  const runtimeTools = runtimeManifest?.tools ?? {};

  for (const [toolId, reqScopes] of Object.entries(runtimeTools)) {
    if (!(toolId in allowedTools)) {
      return false;
    }
    const allowedScopeSet = new Set(allowedTools[toolId] ?? []);
    for (const scope of reqScopes ?? []) {
      if (!allowedScopeSet.has(scope)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Check schema fields against simplified JSON schema specification (type + required + property types).
 */
export function validateAgainstSchema(obj, schema) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return false;
  }
  const required = schema?.required ?? [];
  for (const key of required) {
    if (obj[key] === undefined || obj[key] === null) {
      return false;
    }
  }
  const properties = schema?.properties ?? {};
  for (const [key, val] of Object.entries(obj)) {
    if (key in properties && properties[key].type) {
      const expectedType = properties[key].type;
      if (expectedType === 'number' && typeof val !== 'number') return false;
      if (expectedType === 'string' && typeof val !== 'string') return false;
      if (expectedType === 'boolean' && typeof val !== 'boolean') return false;
    }
  }
  return true;
}

/**
 * Eq. (11): DelegOK(pi) verifies parent links and strictly decreasing remaining delegation budgets.
 */
export function verifyDelegationPath(pathGrants) {
  if (!Array.isArray(pathGrants) || pathGrants.length === 0) {
    return false;
  }
  for (let i = 1; i < pathGrants.length; i += 1) {
    const parent = pathGrants[i - 1];
    const child = pathGrants[i];
    if (child.parentGrantId !== parent.grantId) {
      return false;
    }
    if (child.remainingDelegationDepth < 0 || child.remainingDelegationDepth >= parent.remainingDelegationDepth) {
      return false;
    }
  }
  return true;
}

/**
 * SC-A2A Execution Gateway implementing Algorithms 1, 2, 3 and ordered binary Merkle audit anchoring.
 */
export class ScA2aGateway {
  constructor({ registry, grantContract, auditContract, signer, freshnessMode = 'local', cacheTtlMs = 1000 }) {
    this.registry = registry;
    this.grantContract = grantContract;
    this.auditContract = auditContract;
    this.signer = signer;
    this.freshnessMode = freshnessMode; // 'local' | 'event' | 'cached' | 'sync'
    this.cacheTtlMs = cacheTtlMs;

    this.capabilityCache = new Map();
    this.grantCache = new Map();
    this.localRevokedGrants = new Set();
    this.lastSyncCheck = new Map();
    this.evidenceLogs = new Map(); // grantId -> array of evidence items
  }

  /**
   * Algorithm 1: Canonicalize, hash, verify ToolScopeOK, and register on AgentCapabilityRegistry.
   */
  async registerCapability({
    agentId,
    capabilityId,
    agentCard,
    capabilityManifest,
    runtimeManifest,
    inputSchema,
    outputSchema,
    toolScopeManifest,
    metadataURI = 'ipfs://local-manifest',
  }) {
    if (!verifyToolScopeOK(runtimeManifest, toolScopeManifest)) {
      throw new Error('REJECT: ToolScopeOK failed (Algorithm 1 line 4)');
    }

    const agentIdB32 = idToBytes32(agentId);
    const capIdB32 = idToBytes32(capabilityId);
    const hA = keccakHash(agentCard);
    const hc = keccakHash(capabilityManifest);
    const hR = keccakHash(runtimeManifest);
    const hIn = keccakHash(inputSchema);
    const hOut = keccakHash(outputSchema);
    const hT = keccakHash(toolScopeManifest);

    const tx = await this.registry.connect(this.signer).registerCapability(
      agentIdB32,
      capIdB32,
      hA,
      hc,
      hR,
      hIn,
      hOut,
      hT,
      metadataURI
    );
    const receipt = await tx.wait();

    const record = {
      agentId,
      agentIdB32,
      capabilityId,
      capIdB32,
      hA,
      hc,
      hR,
      hIn,
      hOut,
      hT,
      status: 'active',
      runtimeManifest,
      inputSchema,
      outputSchema,
      toolScopeManifest,
    };
    this.capabilityCache.set(`${agentId}:${capabilityId}`, record);
    return { record, receipt };
  }

  /**
   * Algorithm 2: Issue root or delegated child grant on SessionGrantContract and cache locally.
   */
  async issueSessionGrant({
    grantId,
    requesterAgentId,
    providerAgentId,
    task,
    capabilityId,
    runtimeManifest,
    policyManifest,
    remainingDelegationDepth,
    parentGrantId = null,
    expiresAtSec,
  }) {
    const grantIdB32 = idToBytes32(grantId);
    const reqB32 = idToBytes32(requesterAgentId);
    const provB32 = idToBytes32(providerAgentId);
    const capIdB32 = idToBytes32(capabilityId);
    const taskHash = keccakHash(task);
    const hR = keccakHash(runtimeManifest);
    const hIn = keccakHash(policyManifest.inputSchema);
    const hOut = keccakHash(policyManifest.outputSchema);
    const hT = keccakHash(policyManifest.toolScopeManifest);
    const hP = keccakHash(policyManifest);
    const parentB32 = parentGrantId ? idToBytes32(parentGrantId) : '0x' + '00'.repeat(32);

    const tx = await this.grantContract.connect(this.signer).issueGrant(
      grantIdB32,
      reqB32,
      provB32,
      taskHash,
      capIdB32,
      hR,
      hIn,
      hOut,
      hT,
      hP,
      BigInt(remainingDelegationDepth),
      parentB32,
      BigInt(expiresAtSec)
    );
    const receipt = await tx.wait();
    const onChainGrant = await this.grantContract.getGrant(grantIdB32);

    const cached = {
      grantId,
      grantIdB32,
      requesterAgentId,
      providerAgentId,
      capabilityId,
      taskHash,
      hR,
      hIn,
      hOut,
      hT,
      hP,
      remainingDelegationDepth,
      parentGrantId,
      issuedAtSec: Number(onChainGrant.issuedAt),
      expiresAtSec,
      status: 'active',
      policyManifest,
      runtimeManifest,
    };
    this.grantCache.set(grantId, cached);
    this.evidenceLogs.set(grantId, []);
    return { grant: cached, receipt };
  }

  async revokeGrant(grantId) {
    this.localRevokedGrants.add(grantId);
    const g = this.grantCache.get(grantId);
    if (g) g.status = 'revoked';
    const tx = await this.grantContract.connect(this.signer).revokeGrant(idToBytes32(grantId));
    const receipt = await tx.wait();
    return receipt;
  }

  async _isRevoked(grant) {
    if (this.localRevokedGrants.has(grant.grantId)) {
      return true;
    }
    if (this.freshnessMode === 'local') {
      return false;
    }
    if (this.freshnessMode === 'sync') {
      const active = await this.grantContract.isGrantActive(grant.grantIdB32);
      if (!active) this.localRevokedGrants.add(grant.grantId);
      return !active;
    }
    if (this.freshnessMode === 'cached') {
      const now = Date.now();
      const last = this.lastSyncCheck.get(grant.grantId) ?? 0;
      if (now - last >= this.cacheTtlMs) {
        this.lastSyncCheck.set(grant.grantId, now);
        const active = await this.grantContract.isGrantActive(grant.grantIdB32);
        if (!active) this.localRevokedGrants.add(grant.grantId);
        return !active;
      }
    }
    return false;
  }

  /**
   * Algorithm 3: Gateway-Side A2A Enforcement (lines 1-30).
   */
  async enforceEvent({
    grantId,
    eventType,
    payload,
    delegationPath = null,
    nowEpochSec = Math.floor(Date.now() / 1000),
    policyManifestOverride = null,
    runtimeManifestOverride = null,
  }) {
    const grant = this.grantCache.get(grantId);
    if (!grant) {
      return { decision: 'BLOCK', reason: 'unknown_grant', evidenceEvent: null };
    }
    const cap = this.capabilityCache.get(`${grant.providerAgentId}:${grant.capabilityId}`);
    const PG = policyManifestOverride ?? grant.policyManifest;
    const MR = runtimeManifestOverride ?? grant.runtimeManifest;

    let block = false;
    let reason = 'ok';

    // Lines 2-6: Active grant, window, revocation cache, active capability
    if (grant.status !== 'active' || nowEpochSec < grant.issuedAtSec || nowEpochSec > grant.expiresAtSec) {
      block = true;
      reason = 'grant_inactive_or_expired';
    } else if ((await this._isRevoked(grant)) || !cap || cap.status !== 'active') {
      block = true;
      reason = 'grant_revoked_or_capability_inactive';
    }

    // Lines 7-11: Manifest commitment consistency check v
    const v =
      keccakHash(PG) === grant.hP &&
      keccakHash(MR) === cap?.hR &&
      cap?.hR === grant.hR;
    if (!block && !v) {
      block = true;
      reason = 'manifest_commitment_mismatch';
    }

    // Lines 12-25: Event-type checks
    if (!block && eventType === 'input') {
      const schemaOk = validateAgainstSchema(payload, PG.inputSchema);
      const allowedFields = new Set(PG.allowedInputFields ?? []);
      const disallowed = Object.keys(payload ?? {}).filter((k) => !allowedFields.has(k));
      if (!schemaOk || disallowed.length > 0) {
        block = true;
        reason = disallowed.length > 0 ? `disallowed_fields:${disallowed.join('|')}` : 'input_schema_invalid';
      }
    } else if (!block && eventType === 'tool') {
      const allowedTools = new Set(Object.keys(PG.toolScopeManifest?.tools ?? {}));
      if (!allowedTools.has(payload?.toolId)) {
        block = true;
        reason = `unauthorized_tool:${payload?.toolId ?? 'unknown'}`;
      }
    } else if (!block && eventType === 'artifact') {
      if (!validateAgainstSchema(payload, PG.outputSchema)) {
        block = true;
        reason = 'output_schema_invalid';
      }
    } else if (!block && eventType === 'delegation') {
      const pathOk = verifyDelegationPath(delegationPath ?? []);
      if (grant.remainingDelegationDepth <= 0 || !pathOk) {
        block = true;
        reason = 'delegation_budget_or_path_invalid';
      }
    } else if (!block) {
      block = true;
      reason = 'unsupported_event_type';
    }

    // Line 26: Append evidence event (Eq. 18)
    const log = this.evidenceLogs.get(grantId) ?? [];
    const seq = log.length + 1;
    const timestamp = new Date(nowEpochSec * 1000).toISOString();
    const decision = block ? 'BLOCK' : 'ALLOW';
    const itemHash = keccakHash(payload ?? {});
    const eventHash = hashEvidenceEvent({
      grantIdBytes32: grant.grantIdB32,
      seq,
      eventType,
      itemHash,
      decision,
      reason,
      timestamp,
    });
    const evidenceEvent = { seq, eventType, itemHash, decision, reason, timestamp, eventHash };
    log.push(evidenceEvent);
    this.evidenceLogs.set(grantId, log);

    return { decision, reason, evidenceEvent };
  }

  /**
   * Build Merkle root (Eq. 19) over local evidence log and anchor on AuditAnchorContract.
   */
  async anchorAuditBatch({ anchorId, grantId, sessionId, task }) {
    const grant = this.grantCache.get(grantId);
    const log = this.evidenceLogs.get(grantId) ?? [];
    const tree = buildMerkleTree(
      grant.grantIdB32,
      log.map((e) => e.eventHash)
    );

    const anchorIdB32 = idToBytes32(anchorId);
    const sessionIdHash = keccakHash(sessionId);
    const taskHash = keccakHash(task);

    const tx = await this.auditContract.connect(this.signer).anchorAuditRoot(
      anchorIdB32,
      grant.grantIdB32,
      sessionIdHash,
      taskHash,
      tree.root
    );
    const receipt = await tx.wait();

    return {
      anchorId,
      anchorIdB32,
      auditRoot: tree.root,
      eventCount: log.length,
      tree,
      receipt,
    };
  }
}
