import {
  constants,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  type KeyObject,
} from 'node:crypto';

import { normalizePem } from '../env';

// Maximum allowed character length for a decrypted provider API key.
export const MAX_API_KEY_LENGTH = 400;

// RSA key size in bits generated for new gateway keypairs.
const RSA_MODULUS_LENGTH = 2048;

// Number of random bytes used to generate a new shared bearer token (64 hex chars).
const GATEWAY_TOKEN_BYTES = 32;

// Matches any whitespace character.
const WHITESPACE_PATTERN = /\s/;

// Matches standard RFC 4648 base64 payloads with valid padding and no whitespace.
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// Strict UTF-8 decoder that rejects malformed byte sequences.
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

// Loaded RSA private key alongside its derived public key and canonical fingerprint.
export interface LoadedPrivateKey {
  privateKey: KeyObject;
  publicKey: KeyObject;
  keyFingerprint: string;
}

// Newly generated keypair, fingerprint, and shared bearer token for gateway setup.
export interface GeneratedKeyMaterial {
  publicKeyPem: string;
  privateKeyPem: string;
  keyFingerprint: string;
  gatewayToken: string;
}

/**
 * Error thrown when an encrypted provider API key cannot be decrypted or fails
 * plaintext validation. Never contains ciphertext or plaintext key material.
 */
export class DecryptApiKeyError extends Error {
  constructor(message = 'Failed to decrypt API key') {
    super(message);
    this.name = 'DecryptApiKeyError';
  }
}

/**
 * Resolves a public key from either an existing KeyObject or a PEM string and
 * verifies that it is an RSA public key without echoing PEM content on failure.
 */
function resolvePublicKey(publicKey: KeyObject | string): KeyObject {
  let key: KeyObject;

  if (typeof publicKey === 'string') {
    const normalized = normalizePem(publicKey);
    try {
      key = createPublicKey(normalized);
    } catch {
      throw new Error('Invalid public key PEM');
    }
  } else {
    key = publicKey;
  }

  if (key.type !== 'public' || key.asymmetricKeyType !== 'rsa') {
    throw new Error('Public key must be an RSA public key');
  }

  return key;
}

/**
 * Computes the canonical lowercase 64-character SHA-256 hex fingerprint of an
 * RSA public key exported in SPKI DER format so all callers agree regardless of
 * PEM whitespace or line endings.
 */
export function computePublicKeyFingerprint(publicKey: KeyObject | string): string {
  const key = resolvePublicKey(publicKey);
  const spkiDer = key.export({ type: 'spki', format: 'der' });

  return createHash('sha256').update(spkiDer).digest('hex');
}

/**
 * Normalizes and loads an RSA private key from a PEM string, derives its public
 * key, and computes the canonical SPKI DER SHA-256 fingerprint.
 */
export function loadPrivateKey(privateKeyPem: string): LoadedPrivateKey {
  const normalized = normalizePem(privateKeyPem);

  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(normalized);
  } catch {
    throw new Error('Invalid private key PEM');
  }

  if (privateKey.asymmetricKeyType !== 'rsa') {
    throw new Error('Private key must be an RSA key');
  }

  const publicKey = createPublicKey(privateKey);
  const keyFingerprint = computePublicKeyFingerprint(publicKey);

  return {
    privateKey,
    publicKey,
    keyFingerprint,
  };
}

/**
 * Validates a plaintext provider API key before encryption or after decryption
 * without ever including the key value in thrown error messages.
 */
export function validatePlaintextApiKey(key: string): void {
  if (key.length === 0) {
    throw new Error('API key must not be empty');
  }

  if (WHITESPACE_PATTERN.test(key)) {
    throw new Error('API key must not contain whitespace');
  }

  if (key.length > MAX_API_KEY_LENGTH) {
    throw new Error(`API key must not exceed ${MAX_API_KEY_LENGTH} characters`);
  }
}

/**
 * Encrypts a validated plaintext provider API key using RSA-OAEP with SHA-256
 * and returns the ciphertext as a base64 string.
 */
export function encryptApiKey(publicKey: KeyObject | string, plaintextKey: string): string {
  validatePlaintextApiKey(plaintextKey);
  const key = resolvePublicKey(publicKey);

  try {
    const encrypted = publicEncrypt(
      {
        key,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      Buffer.from(plaintextKey, 'utf8'),
    );

    return encrypted.toString('base64');
  } catch {
    throw new Error('Failed to encrypt API key');
  }
}

/**
 * Decrypts a base64-encoded RSA-OAEP SHA-256 ciphertext using the gateway
 * private key and validates the resulting plaintext API key.
 */
export function decryptApiKey(privateKey: KeyObject, encryptedBase64: string): string {
  if (encryptedBase64.length === 0 || !BASE64_PATTERN.test(encryptedBase64)) {
    throw new DecryptApiKeyError();
  }

  try {
    const ciphertext = Buffer.from(encryptedBase64, 'base64');
    const decrypted = privateDecrypt(
      {
        key: privateKey,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      ciphertext,
    );

    const plaintext = UTF8_DECODER.decode(decrypted);
    validatePlaintextApiKey(plaintext);
    return plaintext;
  } catch {
    throw new DecryptApiKeyError();
  }
}

/**
 * Generates a fresh 2048-bit RSA keypair (PKCS#8 private PEM, SPKI public PEM),
 * its canonical SPKI DER SHA-256 fingerprint, and a 32-byte random hex token.
 */
export function generateGatewayKeyMaterial(): GeneratedKeyMaterial {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: RSA_MODULUS_LENGTH,
    publicKeyEncoding: {
      type: 'spki',
      format: 'pem',
    },
    privateKeyEncoding: {
      type: 'pkcs8',
      format: 'pem',
    },
  });

  const keyFingerprint = computePublicKeyFingerprint(publicKey);
  const gatewayToken = randomBytes(GATEWAY_TOKEN_BYTES).toString('hex');

  return {
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
    keyFingerprint,
    gatewayToken,
  };
}
