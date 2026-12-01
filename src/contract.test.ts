import { describe, expect, it } from 'vitest';

import {
  AGENT_PROVIDERS,
  GATEWAY_ERROR_CODES,
  GATEWAY_VERSION,
  MAX_ENCRYPTED_KEY_LENGTH,
  agentProviderSchema,
  gatewayErrorCodeSchema,
  gatewayErrorSchema,
  healthResponseSchema,
  keyTestRequestSchema,
  keyTestSuccessSchema,
  providerModelSchema,
} from './contract';

describe('contract', () => {
  it('exports the expected gateway version and closed enums', () => {
    expect(GATEWAY_VERSION).toBe('0.6.0');
    expect(AGENT_PROVIDERS).toEqual(['anthropic', 'openai', 'google', 'openrouter']);
    expect(GATEWAY_ERROR_CODES).toEqual([
      'INVALID_REQUEST',
      'UNAUTHORIZED',
      'DECRYPT_FAILED',
      'INVALID_KEY',
      'PROVIDER_UNAVAILABLE',
      'AUDIO_TOO_LONG',
      'TRANSCRIPTION_UNAVAILABLE',
      'DICTATION_SESSION_NOT_FOUND',
    ]);
  });

  describe('agentProviderSchema', () => {
    it.each(AGENT_PROVIDERS)('accepts %s', (provider) => {
      expect(agentProviderSchema.parse(provider)).toBe(provider);
    });

    it('rejects unknown providers', () => {
      expect(agentProviderSchema.safeParse('azure').success).toBe(false);
      expect(agentProviderSchema.safeParse('').success).toBe(false);
    });
  });

  describe('gatewayErrorCodeSchema', () => {
    it.each(GATEWAY_ERROR_CODES)('accepts %s', (code) => {
      expect(gatewayErrorCodeSchema.parse(code)).toBe(code);
    });

    it('rejects unknown error codes', () => {
      expect(gatewayErrorCodeSchema.safeParse('INTERNAL_ERROR').success).toBe(false);
    });
  });

  describe('keyTestRequestSchema', () => {
    it('accepts valid provider and base64 encryptedKey payloads', () => {
      const validBase64 = Buffer.from('ciphertext-payload').toString('base64');
      const parsed = keyTestRequestSchema.parse({
        provider: 'openai',
        encryptedKey: validBase64,
      });

      expect(parsed).toEqual({
        provider: 'openai',
        encryptedKey: validBase64,
      });
    });

    it('accepts base64 payloads at the maximum allowed length', () => {
      const maxBase64 = 'A'.repeat(MAX_ENCRYPTED_KEY_LENGTH);
      expect(
        keyTestRequestSchema.safeParse({
          provider: 'anthropic',
          encryptedKey: maxBase64,
        }).success,
      ).toBe(true);
    });

    it('rejects empty, oversized, or non-base64 encryptedKey values', () => {
      expect(
        keyTestRequestSchema.safeParse({
          provider: 'openai',
          encryptedKey: '',
        }).success,
      ).toBe(false);

      expect(
        keyTestRequestSchema.safeParse({
          provider: 'openai',
          encryptedKey: 'not base64!@#',
        }).success,
      ).toBe(false);

      expect(
        keyTestRequestSchema.safeParse({
          provider: 'openai',
          encryptedKey: 'abc',
        }).success,
      ).toBe(false);

      expect(
        keyTestRequestSchema.safeParse({
          provider: 'openai',
          encryptedKey: 'A'.repeat(MAX_ENCRYPTED_KEY_LENGTH + 4),
        }).success,
      ).toBe(false);
    });
  });

  describe('response schemas', () => {
    it('validates providerModelSchema and keyTestSuccessSchema', () => {
      const model = { id: 'gpt-4.1', name: 'GPT-4.1' };
      expect(providerModelSchema.parse(model)).toEqual(model);

      expect(keyTestSuccessSchema.parse({ ok: true, models: [model] })).toEqual({
        ok: true,
        models: [model],
      });

      expect(providerModelSchema.safeParse({ id: '', name: 'GPT-4.1' }).success).toBe(false);
      expect(keyTestSuccessSchema.safeParse({ ok: false, models: [] }).success).toBe(false);
    });

    it('validates gatewayErrorSchema', () => {
      const errorBody = {
        ok: false,
        code: 'INVALID_KEY',
        message: 'Provider rejected the API key',
      };
      expect(gatewayErrorSchema.parse(errorBody)).toEqual(errorBody);
      expect(gatewayErrorSchema.safeParse({ ...errorBody, ok: true }).success).toBe(false);
      expect(gatewayErrorSchema.safeParse({ ...errorBody, message: '' }).success).toBe(false);
    });

    it('validates healthResponseSchema', () => {
      const fingerprint = 'a'.repeat(64);
      expect(
        healthResponseSchema.parse({
          ok: true,
          version: GATEWAY_VERSION,
          keyFingerprint: fingerprint,
        }),
      ).toEqual({
        ok: true,
        version: GATEWAY_VERSION,
        keyFingerprint: fingerprint,
      });

      expect(
        healthResponseSchema.safeParse({
          ok: true,
          version: GATEWAY_VERSION,
          keyFingerprint: 'not-a-sha256-digest',
        }).success,
      ).toBe(false);
    });
  });
});
