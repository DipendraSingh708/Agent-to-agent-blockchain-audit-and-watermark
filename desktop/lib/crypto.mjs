import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';

/**
 * Deterministically serialize any JSON-compatible value with sorted object keys.
 */
export function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalStringify(item)).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  const entries = keys
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`);
  return '{' + entries.join(',') + '}';
}

/**
 * Compute a SHA-256 hex digest of a payload's canonical JSON representation.
 */
export function sha256Hex(value) {
  return createHash('sha256').update(canonicalStringify(value), 'utf8').digest('hex');
}

/**
 * Generate an Ed25519 keypair in PEM format for a participating party.
 */
export function generatePartyKeyPair(partyId) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    partyId,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

/**
 * Sign a payload using an Ed25519 private key and return a base64 signature.
 */
export function signPayload(payload, privateKeyPem) {
  const data = Buffer.from(canonicalStringify(payload), 'utf8');
  return sign(null, data, privateKeyPem).toString('base64');
}

/**
 * Verify an Ed25519 base64 signature against a payload and public key PEM.
 */
export function verifyPayloadSignature(payload, signatureBase64, publicKeyPem) {
  if (!signatureBase64 || !publicKeyPem) {
    return false;
  }
  try {
    const data = Buffer.from(canonicalStringify(payload), 'utf8');
    const sig = Buffer.from(signatureBase64, 'base64');
    return verify(null, data, publicKeyPem, sig);
  } catch {
    return false;
  }
}
