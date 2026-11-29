import { HTTPException } from 'hono/http-exception';
import { describe, expect, it, vi } from 'vitest';

import { createGatewayApp, type GatewayAppOptions } from './app';
import {
  GATEWAY_VERSION,
  gatewayErrorSchema,
  healthResponseSchema,
  keyTestSuccessSchema,
} from './contract';
import { encryptApiKey, generateGatewayKeyMaterial, loadPrivateKey } from './crypto/keys';

const keyMaterial = generateGatewayKeyMaterial();
const loadedKey = loadPrivateKey(keyMaterial.privateKeyPem);
const otherMaterial = generateGatewayKeyMaterial();

function createTestApp(overrides: Partial<GatewayAppOptions> = {}) {
  return createGatewayApp({
    gatewayToken: keyMaterial.gatewayToken,
    privateKey: loadedKey.privateKey,
    keyFingerprint: loadedKey.keyFingerprint,
    ...overrides,
  });
}

describe('createGatewayApp', () => {
  it('serves GET /v1/health without authentication and returns version and keyFingerprint', async () => {
    const app = createTestApp();

    const response = await app.request('/v1/health');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');

    const body = await response.json();
    expect(healthResponseSchema.parse(body)).toEqual({
      ok: true,
      version: GATEWAY_VERSION,
      keyFingerprint: loadedKey.keyFingerprint,
    });
  });

  it('rejects POST /v1/keys/test when Authorization header is missing or invalid', async () => {
    const app = createTestApp();

    const missingAuth = await app.request('/v1/keys/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'openai', encryptedKey: 'YWJj' }),
    });
    expect(missingAuth.status).toBe(401);
    expect(gatewayErrorSchema.parse(await missingAuth.json())).toEqual({
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });

    const wrongToken = await app.request('/v1/keys/test', {
      method: 'POST',
      headers: {
        authorization: 'Bearer wrong-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ provider: 'openai', encryptedKey: 'YWJj' }),
    });
    expect(wrongToken.status).toBe(401);
    expect(gatewayErrorSchema.parse(await wrongToken.json())).toEqual({
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });
  });

  it('returns 400 INVALID_REQUEST on invalid JSON and schema validation failures at POST /v1/keys/test', async () => {
    const app = createTestApp();

    const badJson = await app.request('/v1/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${keyMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: 'not-valid-json',
    });
    expect(badJson.status).toBe(400);
    expect(gatewayErrorSchema.parse(await badJson.json())).toEqual({
      ok: false,
      code: 'INVALID_REQUEST',
      message: 'Request body must be valid JSON',
    });

    const badSchema = await app.request('/v1/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${keyMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ provider: 'openai', encryptedKey: '***not-base64***' }),
    });
    expect(badSchema.status).toBe(400);
    expect(gatewayErrorSchema.parse(await badSchema.json())).toEqual({
      ok: false,
      code: 'INVALID_REQUEST',
      message: 'Invalid request payload',
    });
  });

  it('returns 422 DECRYPT_FAILED when encryptedKey does not match the gateway private key', async () => {
    const app = createTestApp();
    const encryptedWithOtherKey = encryptApiKey(otherMaterial.publicKeyPem, 'sk-secret-value');

    const response = await app.request('/v1/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${keyMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        provider: 'anthropic',
        encryptedKey: encryptedWithOtherKey,
      }),
    });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(gatewayErrorSchema.parse(body)).toEqual({
      ok: false,
      code: 'DECRYPT_FAILED',
      message: 'Failed to decrypt API key',
    });
    expect(JSON.stringify(body)).not.toContain('sk-secret-value');
  });

  it('returns 422 INVALID_KEY and 502 PROVIDER_UNAVAILABLE for upstream provider failures', async () => {
    const plaintextKey = 'sk-ant-roundtrip-secret';
    const encryptedKey = encryptApiKey(keyMaterial.publicKeyPem, plaintextKey);

    const invalidKeyFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'bad' } }), { status: 401 }),
      );
    const invalidKeyApp = createTestApp({ fetchFn: invalidKeyFetch });

    const invalidKeyResponse = await invalidKeyApp.request('/v1/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${keyMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ provider: 'anthropic', encryptedKey }),
    });

    expect(invalidKeyResponse.status).toBe(422);
    const invalidKeyBody = await invalidKeyResponse.json();
    expect(gatewayErrorSchema.parse(invalidKeyBody)).toEqual({
      ok: false,
      code: 'INVALID_KEY',
      message: 'Anthropic API key is invalid',
    });
    expect(JSON.stringify(invalidKeyBody)).not.toContain(plaintextKey);

    const unavailableFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('ETIMEDOUT'));
    const unavailableApp = createTestApp({ fetchFn: unavailableFetch });

    const unavailableResponse = await unavailableApp.request('/v1/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${keyMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ provider: 'anthropic', encryptedKey }),
    });

    expect(unavailableResponse.status).toBe(502);
    const unavailableBody = await unavailableResponse.json();
    expect(gatewayErrorSchema.parse(unavailableBody)).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach Anthropic API',
    });
    expect(JSON.stringify(unavailableBody)).not.toContain(plaintextKey);
  });

  it('completes an end-to-end encrypted round-trip at POST /v1/keys/test and returns sorted models', async () => {
    const plaintextKey = 'sk-ant-valid-e2e-secret';
    const encryptedKey = encryptApiKey(keyMaterial.publicKeyPem, plaintextKey);
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            { id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet 4' },
            { id: 'claude-3-5-haiku-20241022', display_name: 'Claude 3.5 Haiku' },
          ],
        }),
        { status: 200 },
      ),
    );

    const app = createTestApp({ fetchFn, providerTimeoutMs: 5_000 });

    const response = await app.request('/v1/keys/test', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${keyMaterial.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        provider: 'anthropic',
        encryptedKey,
      }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(keyTestSuccessSchema.parse(body)).toEqual({
      ok: true,
      models: [
        { id: 'claude-3-5-haiku-20241022', name: 'Claude 3.5 Haiku' },
        { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4' },
      ],
    });
    expect(JSON.stringify(body)).not.toContain(plaintextKey);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://api.anthropic.com/v1/models');
    expect(init?.headers).toEqual({
      'x-api-key': plaintextKey,
      'anthropic-version': '2023-06-01',
      accept: 'application/json',
    });
  });

  it('returns a structured 404 JSON error for unknown routes', async () => {
    const app = createTestApp();

    const response = await app.request('/v1/unknown');
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');

    const body = await response.json();
    expect(gatewayErrorSchema.parse(body)).toEqual({
      ok: false,
      code: 'INVALID_REQUEST',
      message: 'Route not found',
    });
  });

  it('maps 4xx HTTPException errors to INVALID_REQUEST without leaking error details', async () => {
    const app = createTestApp();
    app.get('/__test-client-error', () => {
      throw new HTTPException(400, { message: 'leaked-secret-value' });
    });

    const response = await app.request('/__test-client-error');
    expect(response.status).toBe(400);

    const body = await response.json();
    expect(gatewayErrorSchema.parse(body)).toEqual({
      ok: false,
      code: 'INVALID_REQUEST',
      message: 'Invalid request',
    });
    expect(JSON.stringify(body)).not.toContain('leaked-secret-value');
  });

  it('maps 5xx HTTPException and unexpected errors to PROVIDER_UNAVAILABLE without leaking stack traces', async () => {
    const app = createTestApp();
    app.get('/__test-server-http-error', () => {
      throw new HTTPException(502, { message: 'upstream-secret-leak' });
    });
    app.get('/__test-unexpected-error', () => {
      throw new Error('decrypted-key-sk-live-secret');
    });

    const httpErrResponse = await app.request('/__test-server-http-error');
    expect(httpErrResponse.status).toBe(500);
    const httpErrBody = await httpErrResponse.json();
    expect(gatewayErrorSchema.parse(httpErrBody)).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Internal gateway error',
    });
    expect(JSON.stringify(httpErrBody)).not.toContain('upstream-secret-leak');

    const unexpectedResponse = await app.request('/__test-unexpected-error');
    expect(unexpectedResponse.status).toBe(500);
    const unexpectedBody = await unexpectedResponse.json();
    expect(gatewayErrorSchema.parse(unexpectedBody)).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Internal gateway error',
    });
    expect(JSON.stringify(unexpectedBody)).not.toContain('decrypted-key-sk-live-secret');
  });
});
