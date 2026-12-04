import type { KeyObject } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { createBearerAuthMiddleware } from '../auth/bearer';
import { chatStreamRequestSchema } from '../chat/contract';
import {
  streamChatEvents,
  type StreamChatFn,
  formatSseEvent,
  classifyStreamError,
} from '../chat/stream-chat';
import { createChatSseStream } from '../chat/sse-stream';
import {
  GATEWAY_VERSION,
  keyTestRequestSchema,
  type GatewayErrorResponse,
  type HealthResponse,
  type KeyTestSuccessResponse,
} from '../contract';
import { decryptApiKey } from '../crypto/keys';
import { DEFAULT_STT_GOOGLE_MODEL, DEFAULT_STT_OPENAI_MODEL } from '../env';
import { verifyProviderKey } from '../providers/verify-key';
import { transcriptionRequestSchema, type TranscriptionSuccessResponse } from '../stt/contract';
import type { ParakeetEngine } from '../stt/parakeet-engine';
import { createDictationSessions } from '../stt/dictation-sessions';
import type { cloudTranscribe, CloudModelDefaults } from '../stt/cloud-transcribe';
import { dictate, DictationUnavailableError } from '../stt/dictate';
import { decodePcm16Base64, MAX_AUDIO_BODY_BYTES } from '../stt/pcm';
import { pcm16ToWav } from '../stt/wav';
import type { Transcriber } from '../stt/transcriber';
import type { TelemetryService } from '../telemetry/telemetry';
import type { LangfuseQueryOptions } from '../telemetry/langfuse-query';
import { createDictationRouter } from './v1-audio-dictation';
import { createPerformanceRouter } from './v1-performance';
import { createTelemetryRouter } from './v1-telemetry';

// Dependencies required to construct the versioned `/v1` router.
export interface V1RoutesOptions {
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
 * Creates the `/v1` Hono router exposing the public health endpoint and the
 * Bearer-protected provider key verification, streaming chat and audio
 * transcription endpoints.
 */
export function createV1Router(options: V1RoutesOptions): Hono {
  const v1 = new Hono();
  const bearerAuth = createBearerAuthMiddleware(options.gatewayToken);
  const verifyKey = options.verifyKey ?? verifyProviderKey;
  const streamChat =
    options.streamChat ??
    ((params) => streamChatEvents(params, { telemetryService: options.telemetryService }));
  const dictationSessions =
    options.sttEnabled !== false &&
    options.sttEngine !== 'whisper' &&
    options.parakeetEngine !== undefined
      ? createDictationSessions({
          engine: options.parakeetEngine,
          maxSessions: options.sttMaxSessions ?? 4,
          telemetry: options.telemetryService,
        })
      : undefined;

  v1.route('/audio/dictation', createDictationRouter(options.gatewayToken, dictationSessions));
  v1.route('/telemetry', createTelemetryRouter(options.gatewayToken, options.telemetryService));
  v1.route(
    '/telemetry/performance',
    createPerformanceRouter({
      gatewayToken: options.gatewayToken,
      langfuse: options.langfuse,
      fetchFn: options.fetchFn,
    }),
  );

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

  v1.post('/chat/stream', bearerAuth, async (c) => {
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

    const parsed = chatStreamRequestSchema.safeParse(rawBody);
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

    const events = streamChat({
      provider: parsed.data.provider,
      apiKey: plaintextKey,
      model: parsed.data.model,
      reasoningEffort: parsed.data.reasoningEffort,
      system: parsed.data.system,
      systemContext: parsed.data.systemContext,
      messages: parsed.data.messages,
      tools: parsed.data.tools,
      telemetry: parsed.data.telemetry,
      abortSignal: c.req.raw.signal,
    });

    return new Response(createChatSseStream(events, formatSseEvent, classifyStreamError), {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      },
    });
  });

  v1.post(
    '/audio/transcriptions',
    bearerAuth,
    bodyLimit({
      maxSize: MAX_AUDIO_BODY_BYTES,
      onError: (c) => {
        const body: GatewayErrorResponse = {
          ok: false,
          code: 'AUDIO_TOO_LONG',
          message: 'Audio exceeds the maximum duration',
        };
        return c.json(body, 413);
      },
    }),
    async (c) => {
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

      const parsed = transcriptionRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        const body: GatewayErrorResponse = {
          ok: false,
          code: 'INVALID_REQUEST',
          message: 'Invalid request payload',
        };
        return c.json(body, 400);
      }

      const decoded = decodePcm16Base64(parsed.data.audio);
      if (!decoded.ok) {
        const tooLong = decoded.reason === 'too-long';
        const body: GatewayErrorResponse = {
          ok: false,
          code: tooLong ? 'AUDIO_TOO_LONG' : 'INVALID_REQUEST',
          message: tooLong ? 'Audio exceeds the maximum duration' : 'Invalid audio payload',
        };
        return c.json(body, tooLong ? 413 : 400);
      }

      try {
        const result = await dictate(
          {
            privateKey: options.privateKey,
            local: options.transcriber,
            defaults: options.sttDefaults ?? {
              openaiModel: DEFAULT_STT_OPENAI_MODEL,
              googleModel: DEFAULT_STT_GOOGLE_MODEL,
            },
            cloud: options.cloudTranscribe,
            warn: options.warn,
          },
          {
            samples: decoded.samples,
            wav: pcm16ToWav(decoded.pcm),
            language: parsed.data.language,
            provider: parsed.data.provider,
            encryptedKey: parsed.data.encryptedKey,
            model: parsed.data.model,
          },
        );
        const body: TranscriptionSuccessResponse = {
          ok: true,
          text: result.text.trim(),
          language: result.language,
          engine: result.engine,
        };
        return c.json(body, 200);
      } catch (error) {
        const body: GatewayErrorResponse = {
          ok: false,
          code: 'TRANSCRIPTION_UNAVAILABLE',
          message:
            error instanceof DictationUnavailableError
              ? 'Transcription is not available'
              : 'Transcription failed',
        };
        return c.json(body, 503);
      }
    },
  );

  return v1;
}
