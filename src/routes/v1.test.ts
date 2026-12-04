import { describe, expect, it, vi } from 'vitest';

import type { ChatSseEvent } from '../chat/contract';
import type { StreamChatFn } from '../chat/stream-chat';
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

  describe('POST /chat/stream', () => {
    it('rejects requests without a valid bearer token', async () => {
      const router = createV1Router({
        gatewayToken: primaryMaterial.gatewayToken,
        privateKey: primaryKey.privateKey,
        keyFingerprint: primaryKey.keyFingerprint,
      });

      const response = await router.request('/chat/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          provider: 'openai',
          encryptedKey: 'YWJj',
          model: 'gpt-4.1',
          messages: [{ role: 'user', content: 'Hello' }],
        }),
      });

      expect(response.status).toBe(401);
      expect(gatewayErrorSchema.parse(await response.json())).toEqual({
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
    });

    it('returns 400 INVALID_REQUEST on invalid JSON and schema validation errors', async () => {
      const router = createV1Router({
        gatewayToken: primaryMaterial.gatewayToken,
        privateKey: primaryKey.privateKey,
        keyFingerprint: primaryKey.keyFingerprint,
      });

      const badJson = await router.request('/chat/stream', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${primaryMaterial.gatewayToken}`,
          'content-type': 'application/json',
        },
        body: '{invalid-json',
      });
      expect(badJson.status).toBe(400);
      expect(gatewayErrorSchema.parse(await badJson.json())).toEqual({
        ok: false,
        code: 'INVALID_REQUEST',
        message: 'Request body must be valid JSON',
      });

      const badPayload = await router.request('/chat/stream', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${primaryMaterial.gatewayToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          provider: 'openai',
          encryptedKey: 'YWJj',
          model: 'gpt-4.1',
          messages: [],
        }),
      });
      expect(badPayload.status).toBe(400);
      expect(gatewayErrorSchema.parse(await badPayload.json())).toEqual({
        ok: false,
        code: 'INVALID_REQUEST',
        message: 'Invalid request payload',
      });
    });

    it('returns 422 DECRYPT_FAILED when encryptedKey cannot be decrypted', async () => {
      const secret = 'sk-stream-wrong-key-secret';
      const encryptedWithWrongKey = encryptApiKey(secondaryMaterial.publicKeyPem, secret);
      const streamChat = vi.fn<StreamChatFn>();

      const router = createV1Router({
        gatewayToken: primaryMaterial.gatewayToken,
        privateKey: primaryKey.privateKey,
        keyFingerprint: primaryKey.keyFingerprint,
        streamChat,
      });

      const response = await router.request('/chat/stream', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${primaryMaterial.gatewayToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          provider: 'openai',
          encryptedKey: encryptedWithWrongKey,
          model: 'gpt-4.1',
          messages: [{ role: 'user', content: 'Hello' }],
        }),
      });

      expect(response.status).toBe(422);
      expect(streamChat).not.toHaveBeenCalled();

      const body = await response.json();
      expect(gatewayErrorSchema.parse(body)).toEqual({
        ok: false,
        code: 'DECRYPT_FAILED',
        message: 'Failed to decrypt API key',
      });
      expect(JSON.stringify(body)).not.toContain(secret);
    });

    it('decrypts the API key, forwards parameters and abortSignal, and streams SSE events', async () => {
      const plaintextKey = 'sk-openai-stream-secret';
      const encryptedKey = encryptApiKey(primaryMaterial.publicKeyPem, plaintextKey);
      const tools = [
        {
          name: 'users.list',
          description: 'Lists users',
          inputSchema: { type: 'object', properties: { limit: { type: 'integer' } } },
        },
      ];
      const streamChat = vi
        .fn<StreamChatFn>()
        .mockImplementation(async function* (): AsyncGenerator<ChatSseEvent> {
          yield { event: 'text-delta', data: { delta: 'Checking ' } };
          yield {
            event: 'tool-call',
            data: { toolCallId: 'call_1', toolName: 'users.list', input: { limit: 5 } },
          };
          yield {
            event: 'finish',
            data: { finishReason: 'tool-calls', usage: { inputTokens: 12, outputTokens: 8 } },
          };
        });

      const router = createV1Router({
        gatewayToken: primaryMaterial.gatewayToken,
        privateKey: primaryKey.privateKey,
        keyFingerprint: primaryKey.keyFingerprint,
        streamChat,
      });

      const response = await router.request('/chat/stream', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${primaryMaterial.gatewayToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          provider: 'openai',
          encryptedKey,
          model: 'gpt-4.1',
          system: 'Be helpful.',
          systemContext: 'User-specific context.',
          messages: [{ role: 'user', content: 'Show me 5 users' }],
          tools,
          telemetry: {
            turnId: '0123456789abcdef0123456789abcdef',
            sessionId: 'conversation-1',
            userId: 'a'.repeat(64),
            pluginVersion: '0.8.0',
            locale: 'en',
            round: 1,
          },
        }),
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
      expect(response.headers.get('cache-control')).toBe('no-cache, no-transform');
      expect(response.headers.get('x-accel-buffering')).toBe('no');

      const sseBody = await response.text();
      expect(sseBody).toBe(
        'event: text-delta\ndata: {"delta":"Checking "}\n\n' +
          'event: tool-call\ndata: {"toolCallId":"call_1","toolName":"users.list","input":{"limit":5}}\n\n' +
          'event: finish\ndata: {"finishReason":"tool-calls","usage":{"inputTokens":12,"outputTokens":8}}\n\n',
      );
      expect(sseBody).not.toContain(plaintextKey);

      expect(streamChat).toHaveBeenCalledTimes(1);
      const passedParams = streamChat.mock.calls[0]?.[0];
      expect(passedParams).toMatchObject({
        provider: 'openai',
        apiKey: plaintextKey,
        model: 'gpt-4.1',
        system: 'Be helpful.',
        systemContext: 'User-specific context.',
        messages: [{ role: 'user', content: 'Show me 5 users' }],
        tools,
      });
      expect(passedParams?.telemetry?.turnId).toBe('0123456789abcdef0123456789abcdef');
      expect(passedParams?.abortSignal).toBeInstanceOf(AbortSignal);
    });

    it('streams mid-stream error events and supports the default streamChatEvents implementation', async () => {
      const plaintextKey = 'sk-default-stream-secret';
      const encryptedKey = encryptApiKey(primaryMaterial.publicKeyPem, plaintextKey);
      const errorStreamChat = vi.fn<StreamChatFn>().mockImplementation(async function* () {
        yield {
          event: 'error',
          data: { code: 'INVALID_KEY', message: 'Provider rejected the API key' },
        };
      });

      const routerWithMock = createV1Router({
        gatewayToken: primaryMaterial.gatewayToken,
        privateKey: primaryKey.privateKey,
        keyFingerprint: primaryKey.keyFingerprint,
        streamChat: errorStreamChat,
      });

      const errorResponse = await routerWithMock.request('/chat/stream', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${primaryMaterial.gatewayToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          provider: 'anthropic',
          encryptedKey,
          model: 'claude-sonnet-4-6',
          messages: [{ role: 'user', content: 'Hi' }],
        }),
      });

      expect(errorResponse.status).toBe(200);
      expect(await errorResponse.text()).toBe(
        'event: error\ndata: {"code":"INVALID_KEY","message":"Provider rejected the API key"}\n\n',
      );

      const defaultRouter = createV1Router({
        gatewayToken: primaryMaterial.gatewayToken,
        privateKey: primaryKey.privateKey,
        keyFingerprint: primaryKey.keyFingerprint,
      });
      const abortController = new AbortController();
      abortController.abort();

      const defaultResponse = await defaultRouter.request(
        new Request('http://localhost/chat/stream', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${primaryMaterial.gatewayToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            provider: 'openai',
            encryptedKey,
            model: 'gpt-4.1',
            messages: [{ role: 'user', content: 'Abort before network' }],
          }),
          signal: abortController.signal,
        }),
      );

      expect(defaultResponse.status).toBe(200);
      expect(defaultResponse.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
      expect(await defaultResponse.text()).toBe('');
    });
  });
});
