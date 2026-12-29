// SPDX-License-Identifier: MIT
pragma solidity >=0.8.20 <0.10.0;

import "./AgentCapabilityRegistry.sol";

/// @title SessionGrantContract (SC-A2A Algorithm 2)
/// @notice Issues verified root and delegated child session grants with bounded delegation depth and cascading revocation.
contract SessionGrantContract {
    enum GrantStatus {
        None,
        Active,
        Revoked
    }

    struct SessionGrant {
        bytes32 grantId;
        bytes32 requesterAgentId;
        bytes32 providerAgentId;
        bytes32 taskHash;
        bytes32 capabilityId;
        bytes32 runtimeBindingHash;
        bytes32 inputSchemaHash;
        bytes32 outputSchemaHash;
        bytes32 allowedToolScopeHash;
        bytes32 policyHash;
        uint256 remainingDelegationDepth;
        bytes32 parentGrantId;
        uint256 issuedAt;
        uint256 expiresAt;
        GrantStatus status;
        address issuer;
    }

    AgentCapabilityRegistry public immutable registry;
    mapping(bytes32 => SessionGrant) private grants;

    event GrantIssued(
        bytes32 indexed grantId,
        bytes32 indexed parentGrantId,
        bytes32 requesterAgentId,
        bytes32 providerAgentId,
        uint256 remainingDelegationDepth,
        uint256 expiresAt
    );

    event GrantRevoked(
        bytes32 indexed grantId,
        address indexed revokedBy,
        uint256 revokedAt
    );

    constructor(address registryAddress) {
        require(registryAddress != address(0), "Invalid registry");
        registry = AgentCapabilityRegistry(registryAddress);
    }

    function issueGrant(
        bytes32 grantId,
        bytes32 requesterAgentId,
        bytes32 providerAgentId,
        bytes32 taskHash,
        bytes32 capabilityId,
        bytes32 runtimeBindingHash,
        bytes32 inputSchemaHash,
        bytes32 outputSchemaHash,
        bytes32 allowedToolScopeHash,
        bytes32 policyHash,
        uint256 remainingDelegationDepth,
        bytes32 parentGrantId,
        uint256 expiresAt
    ) external {
        require(grantId != bytes32(0), "Empty grantId");
        require(grants[grantId].status == GrantStatus.None, "Grant already exists");
        require(expiresAt > block.timestamp, "Expiration not in future");

        AgentCapabilityRegistry.CapabilityRecord memory cap = registry.getCapability(
            providerAgentId,
            capabilityId
        );
        require(
            cap.status == AgentCapabilityRegistry.CapabilityStatus.Active,
            "Capability not active"
        );
        require(cap.runtimeBindingHash == runtimeBindingHash, "Runtime binding mismatch");
        require(cap.inputSchemaHash == inputSchemaHash, "Input schema mismatch");
        require(cap.outputSchemaHash == outputSchemaHash, "Output schema mismatch");
        require(cap.allowedToolScopeHash == allowedToolScopeHash, "Tool scope mismatch");

        if (parentGrantId != bytes32(0)) {
            SessionGrant storage parent = grants[parentGrantId];
            require(isGrantActive(parentGrantId), "Parent grant inactive or revoked");
            require(parent.remainingDelegationDepth > 0, "Parent delegation budget exhausted");
            require(
                remainingDelegationDepth < parent.remainingDelegationDepth,
                "Child depth must be smaller than parent"
            );
            require(expiresAt <= parent.expiresAt, "Child expiry exceeds parent");
        }

        SessionGrant storage g = grants[grantId];
        g.grantId = grantId;
        g.requesterAgentId = requesterAgentId;
        g.providerAgentId = providerAgentId;
        g.taskHash = taskHash;
        g.capabilityId = capabilityId;
        g.runtimeBindingHash = runtimeBindingHash;
        g.inputSchemaHash = inputSchemaHash;
        g.outputSchemaHash = outputSchemaHash;
        g.allowedToolScopeHash = allowedToolScopeHash;
        g.policyHash = policyHash;
        g.remainingDelegationDepth = remainingDelegationDepth;
        g.parentGrantId = parentGrantId;
        g.issuedAt = block.timestamp;
        g.expiresAt = expiresAt;
        g.status = GrantStatus.Active;
        g.issuer = msg.sender;

        emit GrantIssued(
            grantId,
            parentGrantId,
            requesterAgentId,
            providerAgentId,
            remainingDelegationDepth,
            expiresAt
        );
    }

    function revokeGrant(bytes32 grantId) external {
        SessionGrant storage g = grants[grantId];
        require(g.status == GrantStatus.Active, "Grant not active");
        require(g.issuer == msg.sender, "Only issuer can revoke");
        g.status = GrantStatus.Revoked;
        emit GrantRevoked(grantId, msg.sender, block.timestamp);
    }

    function getGrant(bytes32 grantId) external view returns (SessionGrant memory) {
        return grants[grantId];
    }

    function isGrantActive(bytes32 grantId) public view returns (bool) {
        bytes32 currentId = grantId;
        for (uint256 depth = 0; depth < 32; depth++) {
            SessionGrant storage g = grants[currentId];
            if (g.status != GrantStatus.Active) return false;
            if (block.timestamp > g.expiresAt) return false;
            if (!registry.isCapabilityActive(g.providerAgentId, g.capabilityId)) return false;
            if (g.parentGrantId == bytes32(0)) return true;
            currentId = g.parentGrantId;
        }
        return false;
    }
}
