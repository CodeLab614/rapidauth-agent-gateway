import { constants, generateKeyPairSync, publicEncrypt } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  computePublicKeyFingerprint,
  DecryptApiKeyError,
  decryptApiKey,
  encryptApiKey,
  generateGatewayKeyMaterial,
  loadPrivateKey,
  MAX_API_KEY_LENGTH,
  validatePlaintextApiKey,
} from './keys';

describe('crypto/keys', () => {
  const generated = generateGatewayKeyMaterial();
  const otherGenerated = generateGatewayKeyMaterial();
  const loaded = loadPrivateKey(generated.privateKeyPem);

  describe('generateGatewayKeyMaterial', () => {
    it('generates a valid RSA-2048 keypair, 64-char hex fingerprint, and 64-char hex token', () => {
      expect(generated.privateKeyPem).toContain('-----BEGIN PRIVATE KEY-----');
      expect(generated.publicKeyPem).toContain('-----BEGIN PUBLIC KEY-----');
      expect(generated.keyFingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(generated.gatewayToken).toMatch(/^[a-f0-9]{64}$/);
      expect(generated.gatewayToken).not.toBe(otherGenerated.gatewayToken);
      expect(generated.keyFingerprint).not.toBe(otherGenerated.keyFingerprint);
    });
  });

  describe('computePublicKeyFingerprint', () => {
    it('produces the exact same canonical SPKI DER SHA-256 digest regardless of PEM formatting', () => {
      const escapedPem = generated.publicKeyPem.trim().replace(/\n/g, '\\n');
      const crlfPem = `  ${generated.publicKeyPem.replace(/\n/g, '\r\n')}  `;

      const fromKeyObject = computePublicKeyFingerprint(loaded.publicKey);
      const fromPem = computePublicKeyFingerprint(generated.publicKeyPem);
      const fromEscaped = computePublicKeyFingerprint(escapedPem);
      const fromCrlf = computePublicKeyFingerprint(crlfPem);

      expect(fromKeyObject).toBe(generated.keyFingerprint);
      expect(fromPem).toBe(generated.keyFingerprint);
      expect(fromEscaped).toBe(generated.keyFingerprint);
      expect(fromCrlf).toBe(generated.keyFingerprint);
    });

    it('rejects malformed PEM strings without echoing the input', () => {
      const secretGarbage = 'not-a-pem-secret-payload-xyz';
      let errorMessage = '';

      try {
        computePublicKeyFingerprint(secretGarbage);
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : '';
      }

      expect(errorMessage).toBe('Invalid public key PEM');
      expect(errorMessage).not.toContain(secretGarbage);
    });

    it('rejects non-RSA public keys and private KeyObjects', () => {
      const ed25519 = generateKeyPairSync('ed25519');

      expect(() => computePublicKeyFingerprint(ed25519.publicKey)).toThrow(
        'Public key must be an RSA public key',
      );
      expect(() =>
        computePublicKeyFingerprint(
          ed25519.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        ),
      ).toThrow('Public key must be an RSA public key');
      expect(() => computePublicKeyFingerprint(loaded.privateKey)).toThrow(
        'Public key must be an RSA public key',
      );
    });
  });

  describe('loadPrivateKey', () => {
    it('loads a private key with literal escaped newlines and derives matching public key and fingerprint', () => {
      const escapedPrivatePem = generated.privateKeyPem.trim().replace(/\n/g, '\\n');
      const parsed = loadPrivateKey(escapedPrivatePem);

      expect(parsed.privateKey.asymmetricKeyType).toBe('rsa');
      expect(parsed.publicKey.type).toBe('public');
      expect(parsed.keyFingerprint).toBe(generated.keyFingerprint);
    });

    it('rejects malformed private key PEM without echoing PEM content', () => {
      const secretInput =
        '-----BEGIN PRIVATE KEY-----\nsuper-secret-material\n-----END PRIVATE KEY-----';
      let errorMessage = '';

      try {
        loadPrivateKey(secretInput);
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : '';
      }

      expect(errorMessage).toBe('Invalid private key PEM');
      expect(errorMessage).not.toContain('super-secret-material');
    });

    it('rejects non-RSA private keys without echoing PEM content', () => {
      const ed25519 = generateKeyPairSync('ed25519', {
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      });

      expect(() => loadPrivateKey(ed25519.privateKey)).toThrow('Private key must be an RSA key');
    });
  });

  describe('validatePlaintextApiKey', () => {
    it('accepts valid non-empty API keys up to MAX_API_KEY_LENGTH', () => {
      expect(() => validatePlaintextApiKey('sk-ant-api03-valid_key.123')).not.toThrow();
      expect(() => validatePlaintextApiKey('a'.repeat(MAX_API_KEY_LENGTH))).not.toThrow();
    });

    it('rejects empty keys, keys with whitespace, and overly long keys without leaking values', () => {
      expect(() => validatePlaintextApiKey('')).toThrow('API key must not be empty');

      const spacedSecret = 'sk-live-secret with-space';
      let spaceErr = '';
      try {
        validatePlaintextApiKey(spacedSecret);
      } catch (error) {
        spaceErr = error instanceof Error ? error.message : '';
      }
      expect(spaceErr).toBe('API key must not contain whitespace');
      expect(spaceErr).not.toContain(spacedSecret);

      const longSecret = `sk-${'x'.repeat(MAX_API_KEY_LENGTH)}`;
      let longErr = '';
      try {
        validatePlaintextApiKey(longSecret);
      } catch (error) {
        longErr = error instanceof Error ? error.message : '';
      }
      expect(longErr).toBe(`API key must not exceed ${MAX_API_KEY_LENGTH} characters`);
      expect(longErr).not.toContain(longSecret);
    });
  });

  describe('encryptApiKey and decryptApiKey', () => {
    it('encrypts with public PEM or KeyObject and decrypts back to the exact plaintext key', () => {
      const plaintext = 'sk-proj-test-provider-key-0123456789';

      const fromPem = encryptApiKey(generated.publicKeyPem, plaintext);
      const fromKeyObject = encryptApiKey(loaded.publicKey, plaintext);

      // RSA-OAEP uses random padding so two encryptions of the same plaintext differ.
      expect(fromPem).not.toBe(fromKeyObject);
      expect(decryptApiKey(loaded.privateKey, fromPem)).toBe(plaintext);
      expect(decryptApiKey(loaded.privateKey, fromKeyObject)).toBe(plaintext);
    });

    it('rejects plaintext too large for the RSA modulus without leaking the plaintext', () => {
      const oversizedFor2048 = `sk-${'z'.repeat(250)}`;
      let errorMessage = '';

      try {
        encryptApiKey(loaded.publicKey, oversizedFor2048);
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : '';
      }

      expect(errorMessage).toBe('Failed to encrypt API key');
      expect(errorMessage).not.toContain(oversizedFor2048);
    });

    it('throws DecryptApiKeyError on empty, malformed base64, wrong key, or wrong OAEP hash without leaking ciphertext', () => {
      const plaintext = 'sk-secret-do-not-leak';
      const encryptedForOther = encryptApiKey(otherGenerated.publicKeyPem, plaintext);
      const wrongHashCiphertext = publicEncrypt(
        {
          key: loaded.publicKey,
          padding: constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: 'sha1',
        },
        Buffer.from(plaintext, 'utf8'),
      ).toString('base64');

      for (const badPayload of [
        '',
        'not-valid-base64!!!',
        Buffer.from('too-short').toString('base64'),
        encryptedForOther,
        wrongHashCiphertext,
      ]) {
        let caught: unknown;
        try {
          decryptApiKey(loaded.privateKey, badPayload);
        } catch (error) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(DecryptApiKeyError);
        const err = caught as DecryptApiKeyError;
        expect(err.name).toBe('DecryptApiKeyError');
        expect(err.message).toBe('Failed to decrypt API key');
        if (badPayload.length > 0) {
          expect(err.message).not.toContain(badPayload);
        }
        expect(err.message).not.toContain(plaintext);
      }
    });

    it('throws DecryptApiKeyError when decrypted bytes are invalid UTF-8 or fail plaintext validation', () => {
      const encryptRaw = (buf: Buffer): string =>
        publicEncrypt(
          {
            key: loaded.publicKey,
            padding: constants.RSA_PKCS1_OAEP_PADDING,
            oaepHash: 'sha256',
          },
          buf,
        ).toString('base64');

      const invalidUtf8Ciphertext = encryptRaw(Buffer.from([0xff, 0xfe, 0xfd]));
      const emptyPlaintextCiphertext = encryptRaw(Buffer.alloc(0));
      const whitespacePlaintextCiphertext = encryptRaw(
        Buffer.from('sk-secret with spaces', 'utf8'),
      );

      for (const ciphertext of [
        invalidUtf8Ciphertext,
        emptyPlaintextCiphertext,
        whitespacePlaintextCiphertext,
      ]) {
        expect(() => decryptApiKey(loaded.privateKey, ciphertext)).toThrow(DecryptApiKeyError);
      }
    });
  });
});
