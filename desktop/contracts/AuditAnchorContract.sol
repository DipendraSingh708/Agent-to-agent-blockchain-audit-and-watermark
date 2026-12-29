// SPDX-License-Identifier: MIT
pragma solidity >=0.8.20 <0.10.0;

import "./SessionGrantContract.sol";

/// @title AuditAnchorContract (SC-A2A Merkle Anchors + Cross-Signed Acceptance/Outcome Completeness Commitments)
/// @notice Stores compact Merkle audit roots and deadline-anchored task acceptance/outcome commitments while keeping payloads off-chain.
contract AuditAnchorContract {
    struct AuditAnchor {
        bytes32 anchorId;
        bytes32 grantId;
        bytes32 sessionIdHash;
        bytes32 taskHash;
        bytes32 auditRoot;
        uint256 anchoredAt;
        address anchoredBy;
    }

    struct TaskCommitment {
        bytes32 taskIdHash;
        bytes32 parentTaskIdHash;
        bytes32 grantId;
        bytes32 acceptanceHash;
        bytes32 policyRuleHash;
        uint256 deadlineAt;
        bytes32 outcomeHash;
        uint8 outcomeCode; // 0=None, 1=Completed, 2=Failed, 3=Cancelled, 4=Conflicted
        uint256 outcomeAnchoredAt;
        address requesterReporter;
        address providerReporter;
        bool acceptanceAnchored;
        bool outcomeAnchored;
        address anchoredBy;
    }

    SessionGrantContract public immutable grantContract;
    mapping(bytes32 => AuditAnchor) private anchors;
    mapping(bytes32 => bool) public isPlanningRoot;
    mapping(bytes32 => TaskCommitment) private taskCommitments;

    event AuditRootAnchored(
        bytes32 indexed anchorId,
        bytes32 indexed grantId,
        bytes32 auditRoot,
        uint256 anchoredAt,
        address indexed anchoredBy
    );

    event AcceptanceAnchored(
        bytes32 indexed taskIdHash,
        bytes32 indexed parentTaskIdHash,
        bytes32 indexed grantId,
        bytes32 acceptanceHash,
        bytes32 policyRuleHash,
        uint256 deadlineAt
    );

    event OutcomeAnchored(
        bytes32 indexed taskIdHash,
        bytes32 outcomeHash,
        uint8 outcomeCode,
        uint256 anchoredAt,
        address indexed anchoredBy
    );

    event OutcomeConflictDetected(
        bytes32 indexed taskIdHash,
        bytes32 firstOutcomeHash,
        bytes32 conflictingOutcomeHash,
        address indexed reportedBy
    );

    constructor(address grantContractAddress) {
        require(grantContractAddress != address(0), "Invalid grant contract");
        grantContract = SessionGrantContract(grantContractAddress);
    }

    function anchorAuditRoot(
        bytes32 anchorId,
        bytes32 grantId,
        bytes32 sessionIdHash,
        bytes32 taskHash,
        bytes32 auditRoot
    ) external {
        _storeRoot(anchorId, grantId, sessionIdHash, taskHash, auditRoot);
    }

    // A planning attestation is a distinct, live-grant commitment. Generic
    // retrospective audit batches cannot be used as a planning attestation.
    function anchorPlanningRoot(
        bytes32 anchorId,
        bytes32 grantId,
        bytes32 sessionIdHash,
        bytes32 taskHash,
        bytes32 auditRoot
    ) external {
        require(grantContract.isGrantActive(grantId), "Grant inactive or revoked");
        require(grantContract.getGrant(grantId).taskHash == taskHash, "Wrong planning task");
        require(sessionIdHash != bytes32(0), "Missing session");
        _storeRoot(anchorId, grantId, sessionIdHash, taskHash, auditRoot);
        isPlanningRoot[anchorId] = true;
    }

    function _storeRoot(
        bytes32 anchorId,
        bytes32 grantId,
        bytes32 sessionIdHash,
        bytes32 taskHash,
        bytes32 auditRoot
    ) internal {
        require(anchorId != bytes32(0) && auditRoot != bytes32(0), "Invalid anchor");
        require(anchors[anchorId].anchoredAt == 0, "Anchor exists");
        SessionGrantContract.SessionGrant memory g = grantContract.getGrant(grantId);
        require(g.status != SessionGrantContract.GrantStatus.None, "Unknown grant");

        require(msg.sender == g.issuer, "Only grant issuer");
        anchors[anchorId] = AuditAnchor({
            anchorId: anchorId,
            grantId: grantId,
            sessionIdHash: sessionIdHash,
            taskHash: taskHash,
            auditRoot: auditRoot,
            anchoredAt: block.timestamp,
            anchoredBy: msg.sender
        });

        emit AuditRootAnchored(anchorId, grantId, auditRoot, block.timestamp, msg.sender);
    }

    function anchorAcceptance(
        bytes32 taskIdHash,
        bytes32 parentTaskIdHash,
        bytes32 grantId,
        bytes32 acceptanceHash,
        bytes32 policyRuleHash,
        uint256 deadlineAt,
        address requesterReporter,
        address providerReporter
    ) external {
        require(taskIdHash != bytes32(0) && acceptanceHash != bytes32(0), "Invalid acceptance");
        require(!taskCommitments[taskIdHash].acceptanceAnchored, "Acceptance already anchored");
        require(grantContract.isGrantActive(grantId), "Grant inactive or revoked");

        require(grantContract.getGrant(grantId).issuer == msg.sender, "Only grant issuer");
        require(requesterReporter != address(0) && providerReporter != address(0)
            && requesterReporter != providerReporter, "Distinct reporters required");
        taskCommitments[taskIdHash] = TaskCommitment({
            taskIdHash: taskIdHash,
            parentTaskIdHash: parentTaskIdHash,
            grantId: grantId,
            acceptanceHash: acceptanceHash,
            policyRuleHash: policyRuleHash,
            deadlineAt: deadlineAt,
            outcomeHash: bytes32(0),
            outcomeCode: 0,
            outcomeAnchoredAt: 0,
            requesterReporter: requesterReporter,
            providerReporter: providerReporter,
            acceptanceAnchored: true,
            outcomeAnchored: false,
            anchoredBy: msg.sender
        });

        emit AcceptanceAnchored(
            taskIdHash,
            parentTaskIdHash,
            grantId,
            acceptanceHash,
            policyRuleHash,
            deadlineAt
        );
    }

    function anchorOutcome(
        bytes32 taskIdHash,
        bytes32 outcomeHash,
        uint8 outcomeCode
    ) external {
        require(outcomeHash != bytes32(0), "Invalid outcomeHash");
        require(outcomeCode >= 1 && outcomeCode <= 3, "Invalid outcomeCode");
        TaskCommitment storage tc = taskCommitments[taskIdHash];
        require(tc.acceptanceAnchored, "Acceptance must be anchored first");

        require(msg.sender == tc.requesterReporter || msg.sender == tc.providerReporter, "Unknown reporter");
        if (!tc.outcomeAnchored) {
            tc.outcomeHash = outcomeHash;
            tc.outcomeCode = outcomeCode;
            tc.outcomeAnchoredAt = block.timestamp;
            tc.outcomeAnchored = true;
            emit OutcomeAnchored(taskIdHash, outcomeHash, outcomeCode, block.timestamp, msg.sender);
        } else if (tc.outcomeHash != outcomeHash || tc.outcomeCode != outcomeCode) {
            bytes32 prevHash = tc.outcomeHash;
            tc.outcomeCode = 4; // Conflicted
            emit OutcomeConflictDetected(taskIdHash, prevHash, outcomeHash, msg.sender);
        }
    }

    function getAnchor(bytes32 anchorId) external view returns (AuditAnchor memory) {
        return anchors[anchorId];
    }

    function getTaskCommitment(bytes32 taskIdHash) external view returns (TaskCommitment memory) {
        return taskCommitments[taskIdHash];
    }
}
