import type { KeyObject } from 'node:crypto';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

import type { StreamChatFn } from './chat/stream-chat';
import type { GatewayErrorResponse } from './contract';
import type { verifyProviderKey } from './providers/verify-key';
import { createV1Router } from './routes/v1';
import type { cloudTranscribe, CloudModelDefaults } from './stt/cloud-transcribe';
import type { Transcriber } from './stt/transcriber';
import type { ParakeetEngine } from './stt/parakeet-engine';
import type { TelemetryService } from './telemetry/telemetry';
import type { LangfuseQueryOptions } from './telemetry/langfuse-query';

// Configuration options required to initialize the gateway Hono application.
export interface GatewayAppOptions {
  gatewayToken: string;
  privateKey: KeyObject;
  keyFingerprint: string;
  verifyKey?: typeof verifyProviderKey;
  streamChat?: StreamChatFn;
  fetchFn?: typeof fetch;
  providerTimeoutMs?: number;
  transcriber?: Transcriber;
  sttDefaults?: CloudModelDefaults;
  cloudTranscribe?: typeof cloudTranscribe;
  warn?: (message: string) => void;
  sttEnabled?: boolean;
  sttEngine?: 'parakeet' | 'whisper';
  sttMaxSessions?: number;
  parakeetEngine?: Pick<ParakeetEngine, 'createSegmenter' | 'transcribeSegment'>;
  telemetryService?: TelemetryService;
  langfuse?: Omit<LangfuseQueryOptions, 'fetchFn'>;
}

/**
 * Builds the gateway Hono application with standardized JSON error handling
 * and the versioned `/v1` router mounted.
 */
export function createGatewayApp(options: GatewayAppOptions): Hono {
  const app = new Hono();
  const v1 = createV1Router(options);

  app.route('/v1', v1);

  app.notFound((c) => {
    const body: GatewayErrorResponse = {
      ok: false,
      code: 'INVALID_REQUEST',
      message: 'Route not found',
    };
    return c.json(body, 404);
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException && err.status >= 400 && err.status < 500) {
      const body: GatewayErrorResponse = {
        ok: false,
        code: 'INVALID_REQUEST',
        message: 'Invalid request',
      };
      return c.json(body, err.status);
    }

    const body: GatewayErrorResponse = {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Internal gateway error',
    };
    return c.json(body, 500);
  });

  return app;
}
