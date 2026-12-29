// SPDX-License-Identifier: MIT
pragma solidity >=0.8.20 <0.10.0;

/// @title AgentCapabilityRegistry (SC-A2A Algorithm 1)
/// @notice Stores compact Keccak-256 commitments for agent cards, runtime bindings, schemas, and tool scopes.
contract AgentCapabilityRegistry {
    enum CapabilityStatus {
        None,
        Active,
        Suspended,
        Deprecated,
        Revoked
    }

    struct CapabilityRecord {
        bytes32 agentId;
        address owner;
        bytes32 agentCardHash;
        bytes32 capabilityId;
        bytes32 capabilityDescriptorHash;
        bytes32 runtimeBindingHash;
        bytes32 inputSchemaHash;
        bytes32 outputSchemaHash;
        bytes32 allowedToolScopeHash;
        CapabilityStatus status;
        string metadataURI;
    }

    mapping(bytes32 => address) public agentOwner;
    mapping(bytes32 => mapping(bytes32 => CapabilityRecord)) private capabilities;

    event CapabilityRegistered(
        bytes32 indexed agentId,
        bytes32 indexed capabilityId,
        address indexed owner,
        bytes32 runtimeBindingHash,
        bytes32 allowedToolScopeHash
    );

    event CapabilityStatusUpdated(
        bytes32 indexed agentId,
        bytes32 indexed capabilityId,
        CapabilityStatus newStatus
    );

    function registerCapability(
        bytes32 agentId,
        bytes32 capabilityId,
        bytes32 agentCardHash,
        bytes32 capabilityDescriptorHash,
        bytes32 runtimeBindingHash,
        bytes32 inputSchemaHash,
        bytes32 outputSchemaHash,
        bytes32 allowedToolScopeHash,
        string calldata metadataURI
    ) external {
        require(agentId != bytes32(0) && capabilityId != bytes32(0), "Invalid IDs");
        address currentOwner = agentOwner[agentId];
        if (currentOwner == address(0)) {
            agentOwner[agentId] = msg.sender;
        } else {
            require(currentOwner == msg.sender, "Not authorized to update agent");
        }

        capabilities[agentId][capabilityId] = CapabilityRecord({
            agentId: agentId,
            owner: msg.sender,
            agentCardHash: agentCardHash,
            capabilityId: capabilityId,
            capabilityDescriptorHash: capabilityDescriptorHash,
            runtimeBindingHash: runtimeBindingHash,
            inputSchemaHash: inputSchemaHash,
            outputSchemaHash: outputSchemaHash,
            allowedToolScopeHash: allowedToolScopeHash,
            status: CapabilityStatus.Active,
            metadataURI: metadataURI
        });

        emit CapabilityRegistered(
            agentId,
            capabilityId,
            msg.sender,
            runtimeBindingHash,
            allowedToolScopeHash
        );
    }

    function updateStatus(
        bytes32 agentId,
        bytes32 capabilityId,
        CapabilityStatus newStatus
    ) external {
        require(agentOwner[agentId] == msg.sender, "Not authorized");
        require(capabilities[agentId][capabilityId].status != CapabilityStatus.None, "Capability missing");
        require(newStatus != CapabilityStatus.None, "Invalid status");
        capabilities[agentId][capabilityId].status = newStatus;
        emit CapabilityStatusUpdated(agentId, capabilityId, newStatus);
    }

    function getCapability(
        bytes32 agentId,
        bytes32 capabilityId
    ) external view returns (CapabilityRecord memory) {
        return capabilities[agentId][capabilityId];
    }

    function isCapabilityActive(
        bytes32 agentId,
        bytes32 capabilityId
    ) external view returns (bool) {
        return capabilities[agentId][capabilityId].status == CapabilityStatus.Active;
    }
}
