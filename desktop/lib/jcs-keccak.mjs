import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { keccak256, toUtf8Bytes, solidityPacked, zeroPadValue, toBeHex } from 'ethers';

/**
 * RFC 8785 JSON Canonicalization Scheme (JCS) serialization.
 */
export function jcsStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => (item === undefined ? 'null' : jcsStringify(item))).join(',') + ']';
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${jcsStringify(value[k])}`).join(',') + '}';
}

/**
 * Keccak-256 hash H(.) matching SC-A2A Section III-H (JCS for JSON, raw bytes for binary).
 */
export function keccakHash(input) {
  if (input instanceof Uint8Array) {
    return keccak256(input);
  }
  if (typeof input === 'string' && /^0x[0-9a-fA-F]{64}$/.test(input)) {
    return input.toLowerCase();
  }
  const canonical = typeof input === 'string' ? input : jcsStringify(input);
  return keccak256(toUtf8Bytes(canonical));
}

export function idToBytes32(id) {
  return keccak256(toUtf8Bytes(String(id)));
}

/**
 * Eq. (18): e_i = H(g || i || type_i || H(x_i) || decision_i || reason_i || tau_i)
 */
export function hashEvidenceEvent({ grantIdBytes32, seq, eventType, itemHash, decision, reason, timestamp }) {
  return keccak256(
    solidityPacked(
      ['bytes32', 'uint256', 'string', 'bytes32', 'string', 'string', 'string'],
      [grantIdBytes32, BigInt(seq), eventType, itemHash, decision, reason, timestamp]
    )
  );
}

function hashLeaf(grantIdBytes32, seq, eventHash) {
  return keccak256(
    solidityPacked(
      ['string', 'bytes32', 'uint256', 'bytes32'],
      ['SC-A2A-LEAF', grantIdBytes32, BigInt(seq), eventHash]
    )
  );
}

function hashInternalNode(left, right) {
  return keccak256(solidityPacked(['string', 'bytes32', 'bytes32'], ['SC-A2A-NODE', left, right]));
}

/**
 * Eq. (19): Domain-separated ordered binary Merkle tree with odd-node promotion.
 */
export function buildMerkleTree(grantIdBytes32, eventHashes) {
  if (eventHashes.length === 0) {
    const emptyRoot = keccak256(solidityPacked(['string', 'bytes32'], ['SC-A2A-EMPTY', grantIdBytes32]));
    return { root: emptyRoot, leaves: [], layers: [[emptyRoot]], getProof: () => [] };
  }

  const leaves = eventHashes.map((eHash, idx) => hashLeaf(grantIdBytes32, idx + 1, eHash));
  const layers = [leaves];
  let current = leaves;

  while (current.length > 1) {
    const next = [];
    for (let i = 0; i < current.length; i += 2) {
      if (i + 1 < current.length) {
        next.push(hashInternalNode(current[i], current[i + 1]));
      } else {
        // Odd node promoted directly to next level (Section III-H, p. 9)
        next.push(current[i]);
      }
    }
    layers.push(next);
    current = next;
  }

  function getProof(zeroBasedIndex) {
    const proof = [];
    let idx = zeroBasedIndex;
    for (let level = 0; level < layers.length - 1; level += 1) {
      const layer = layers[level];
      const isRight = idx % 2 === 1;
      const siblingIdx = isRight ? idx - 1 : idx + 1;
      if (siblingIdx < layer.length) {
        proof.push({
          position: isRight ? 'left' : 'right',
          hash: layer[siblingIdx],
        });
      }
      idx = Math.floor(idx / 2);
    }
    return proof;
  }

  return {
    root: layers[layers.length - 1][0],
    leaves,
    layers,
    getProof,
  };
}

export function verifyMerkleProof({ grantIdBytes32, seq, eventHash, proof, expectedRoot }) {
  let hash = hashLeaf(grantIdBytes32, seq, eventHash);
  for (const step of proof) {
    hash = step.position === 'left'
      ? hashInternalNode(step.hash, hash)
      : hashInternalNode(hash, step.hash);
  }
  return hash.toLowerCase() === expectedRoot.toLowerCase();
}

export function generatePartyKeyPair(partyId) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    partyId,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

export function signJcsPayload(payload, privateKeyPem) {
  const bytes = Buffer.from(jcsStringify(payload), 'utf8');
  return sign(null, bytes, privateKeyPem).toString('base64');
}

export function verifyJcsSignature(payload, signatureBase64, publicKeyPem) {
  if (!signatureBase64 || !publicKeyPem) return false;
  try {
    const bytes = Buffer.from(jcsStringify(payload), 'utf8');
    return verify(null, bytes, publicKeyPem, Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}

export function padUint256(num) {
  return zeroPadValue(toBeHex(BigInt(num)), 32);
}
