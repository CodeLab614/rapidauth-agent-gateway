import { describe, expect, it, vi } from 'vitest';

import {
  GATEWAY_VERSION,
  gatewayErrorSchema,
  healthResponseSchema,
  keyTestSuccessSchema,
} from '../contract';
import { encryptApiKey, generateGatewayKeyMaterial, loadPrivateKey } from '../crypto/keys';
import type { verifyProviderKey } from '../providers/verify-key';
import { createV1Router } from './v1';

const primaryMaterial = generateGatewayKeyMaterial();
const primaryKey = loadPrivateKey(primaryMaterial.privateKeyPem);
const secondaryMaterial = generateGatewayKeyMaterial();

describe('createV1Router', () => {
  it('exposes GET /health publicly without bearer authentication', async () => {
    const router = createV1Router({
      gatewayToken: primaryMaterial.gatewayToken,
      privateKey: primaryKey.privateKey,
      keyFingerprint: primaryKey.keyFingerprint,
    });

    const response = await router.request('/health');
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(healthResponseSchema.parse(body)).toEqual({
      ok: true,
      version: GATEWAY_VERSION,
      keyFingerprint: primaryKey.keyFingerprint,
    });
  });

  it('rejects POST /keys/test without a valid bearer token', async () => {
    const router = createV1Router({
      gatewayToken: primaryMaterial.gatewayToken,
      privateKey: primaryKey.privateKey,
      keyFingerprint: primaryKey.keyFingerprint,
    });

    const response = await router.request('/keys/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'openai', encryptedKey: 'YWJj' }),
    });

    expect(response.status).toBe(401);
    const body = await response.json();
    expect(gatewayErrorSchema.parse(body)).toEqual({
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });
  });

  it('returns 400 INVALID_REQUEST when the body is not valid JSON', async () => {
    const router = createV1Router({
      gatewayToken: primaryMaterial.gatewayToken,
      privateKey: primaryKey.privateKey,
      keyFingerprint: primaryKey.keyFingerprint,
    });

    const response = await router.request('/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${primaryMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: '{invalid-json',
    });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(gatewayErrorSchema.parse(body)).toEqual({
      ok: false,
      code: 'INVALID_REQUEST',
      message: 'Request body must be valid JSON',
    });
  });

  it('returns 400 INVALID_REQUEST when the payload fails schema validation', async () => {
    const router = createV1Router({
      gatewayToken: primaryMaterial.gatewayToken,
      privateKey: primaryKey.privateKey,
      keyFingerprint: primaryKey.keyFingerprint,
    });

    const response = await router.request('/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${primaryMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ provider: 'unsupported', encryptedKey: 'YWJj' }),
    });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(gatewayErrorSchema.parse(body)).toEqual({
      ok: false,
      code: 'INVALID_REQUEST',
      message: 'Invalid request payload',
    });
  });

  it('returns 422 DECRYPT_FAILED when encryptedKey cannot be decrypted by the gateway private key', async () => {
    const encryptedWithWrongKey = encryptApiKey(
      secondaryMaterial.publicKeyPem,
      'sk-secret-provider-key',
    );
    const verifyKey = vi.fn<typeof verifyProviderKey>();

    const router = createV1Router({
      gatewayToken: primaryMaterial.gatewayToken,
      privateKey: primaryKey.privateKey,
      keyFingerprint: primaryKey.keyFingerprint,
      verifyKey,
    });

    const response = await router.request('/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${primaryMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        provider: 'openai',
        encryptedKey: encryptedWithWrongKey,
      }),
    });

    expect(response.status).toBe(422);
    expect(verifyKey).not.toHaveBeenCalled();

    const body = await response.json();
    expect(gatewayErrorSchema.parse(body)).toEqual({
      ok: false,
      code: 'DECRYPT_FAILED',
      message: 'Failed to decrypt API key',
    });
    expect(JSON.stringify(body)).not.toContain('sk-secret-provider-key');
  });

  it('decrypts the API key, forwards transport options, and returns 200 with models on success', async () => {
    const plaintextKey = 'sk-openai-live-secret';
    const encryptedKey = encryptApiKey(primaryMaterial.publicKeyPem, plaintextKey);
    const fetchFn = vi.fn<typeof fetch>();
    const verifyKey = vi.fn<typeof verifyProviderKey>().mockResolvedValue({
      ok: true,
      models: [{ id: 'gpt-4.1', name: 'gpt-4.1' }],
    });

    const router = createV1Router({
      gatewayToken: primaryMaterial.gatewayToken,
      privateKey: primaryKey.privateKey,
      keyFingerprint: primaryKey.keyFingerprint,
      verifyKey,
      fetchFn,
      providerTimeoutMs: 4_500,
    });

    const response = await router.request('/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${primaryMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        provider: 'openai',
        encryptedKey,
      }),
    });

    expect(response.status).toBe(200);
    expect(verifyKey).toHaveBeenCalledWith('openai', plaintextKey, {
      fetchFn,
      timeoutMs: 4_500,
    });

    const body = await response.json();
    expect(keyTestSuccessSchema.parse(body)).toEqual({
      ok: true,
      models: [{ id: 'gpt-4.1', name: 'gpt-4.1' }],
    });
    expect(JSON.stringify(body)).not.toContain(plaintextKey);
  });

  it('returns 422 INVALID_KEY when provider verification rejects the key', async () => {
    const encryptedKey = encryptApiKey(primaryMaterial.publicKeyPem, 'sk-invalid-secret');
    const verifyKey = vi.fn<typeof verifyProviderKey>().mockResolvedValue({
      ok: false,
      code: 'INVALID_KEY',
      message: 'Anthropic API key is invalid',
    });

    const router = createV1Router({
      gatewayToken: primaryMaterial.gatewayToken,
      privateKey: primaryKey.privateKey,
      keyFingerprint: primaryKey.keyFingerprint,
      verifyKey,
    });

    const response = await router.request('/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${primaryMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        provider: 'anthropic',
        encryptedKey,
      }),
    });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(gatewayErrorSchema.parse(body)).toEqual({
      ok: false,
      code: 'INVALID_KEY',
      message: 'Anthropic API key is invalid',
    });
  });

  it('returns 502 PROVIDER_UNAVAILABLE when provider verification fails due to upstream issues', async () => {
    const encryptedKey = encryptApiKey(primaryMaterial.publicKeyPem, 'sk-temp-failure');
    const verifyKey = vi.fn<typeof verifyProviderKey>().mockResolvedValue({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Google API is unavailable',
    });

    const router = createV1Router({
      gatewayToken: primaryMaterial.gatewayToken,
      privateKey: primaryKey.privateKey,
      keyFingerprint: primaryKey.keyFingerprint,
      verifyKey,
    });

    const response = await router.request('/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${primaryMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        provider: 'google',
        encryptedKey,
      }),
    });

    expect(response.status).toBe(502);
    const body = await response.json();
    expect(gatewayErrorSchema.parse(body)).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Google API is unavailable',
    });
  });

  it('uses the default verifyProviderKey implementation when verifyKey override is omitted', async () => {
    const encryptedKey = encryptApiKey(primaryMaterial.publicKeyPem, 'sk-default-verifier');
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ data: [{ id: 'gpt-4o' }] }), { status: 200 }),
      );

    const router = createV1Router({
      gatewayToken: primaryMaterial.gatewayToken,
      privateKey: primaryKey.privateKey,
      keyFingerprint: primaryKey.keyFingerprint,
      fetchFn,
    });

    const response = await router.request('/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${primaryMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        provider: 'openai',
        encryptedKey,
      }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(keyTestSuccessSchema.parse(body)).toEqual({
      ok: true,
      models: [{ id: 'gpt-4o', name: 'gpt-4o' }],
    });
  });
});
