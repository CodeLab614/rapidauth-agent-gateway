import type { KeyObject } from 'node:crypto';
import { Hono } from 'hono';

import { createBearerAuthMiddleware } from '../auth/bearer';
import {
  GATEWAY_VERSION,
  keyTestRequestSchema,
  type GatewayErrorResponse,
  type HealthResponse,
  type KeyTestSuccessResponse,
} from '../contract';
import { decryptApiKey } from '../crypto/keys';
import { verifyProviderKey } from '../providers/verify-key';

// Dependencies required to construct the versioned `/v1` router.
export interface V1RoutesOptions {
  gatewayToken: string;
  privateKey: KeyObject;
  keyFingerprint: string;
  verifyKey?: typeof verifyProviderKey;
  fetchFn?: typeof fetch;
  providerTimeoutMs?: number;
}

/**
 * Creates the `/v1` Hono router exposing the public health endpoint and the
 * Bearer-protected provider key verification endpoint.
 */
export function createV1Router(options: V1RoutesOptions): Hono {
  const v1 = new Hono();
  const bearerAuth = createBearerAuthMiddleware(options.gatewayToken);
  const verifyKey = options.verifyKey ?? verifyProviderKey;

  v1.get('/health', (c) => {
    const body: HealthResponse = {
      ok: true,
      version: GATEWAY_VERSION,
      keyFingerprint: options.keyFingerprint,
    };
    return c.json(body, 200);
  });

  v1.post('/keys/test', bearerAuth, async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      const body: GatewayErrorResponse = {
        ok: false,
        code: 'INVALID_REQUEST',
        message: 'Request body must be valid JSON',
      };
      return c.json(body, 400);
    }

    const parsed = keyTestRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const body: GatewayErrorResponse = {
        ok: false,
        code: 'INVALID_REQUEST',
        message: 'Invalid request payload',
      };
      return c.json(body, 400);
    }

    let plaintextKey: string;
    try {
      plaintextKey = decryptApiKey(options.privateKey, parsed.data.encryptedKey);
    } catch {
      const body: GatewayErrorResponse = {
        ok: false,
        code: 'DECRYPT_FAILED',
        message: 'Failed to decrypt API key',
      };
      return c.json(body, 422);
    }

    const verification = await verifyKey(parsed.data.provider, plaintextKey, {
      fetchFn: options.fetchFn,
      timeoutMs: options.providerTimeoutMs,
    });

    if (verification.ok) {
      const body: KeyTestSuccessResponse = {
        ok: true,
        models: verification.models,
      };
      return c.json(body, 200);
    }

    const status = verification.code === 'INVALID_KEY' ? 422 : 502;
    const body: GatewayErrorResponse = {
      ok: false,
      code: verification.code,
      message: verification.message,
    };
    return c.json(body, status);
  });

  // Reserved extension point for Piece 2: POST /v1/chat/stream (Bearer-protected streaming chat).

  return v1;
}
