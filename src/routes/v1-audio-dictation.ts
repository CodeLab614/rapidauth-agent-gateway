import { z } from 'zod';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { createBearerAuthMiddleware } from '../auth/bearer';
import type { GatewayErrorResponse } from '../contract';
import { DICTATION_CHUNK_MAX_SECONDS, type DictationSessions } from '../stt/dictation-sessions';
import { decodePcm16Base64, STT_SAMPLE_RATE } from '../stt/pcm';

// Shared request shape for session finish and cancellation.
const subjectRequestSchema = z.object({ subject: z.string().min(1).max(128) });

// Request shape for opening a live dictation session.
const startRequestSchema = subjectRequestSchema.extend({ sampleRate: z.literal(STT_SAMPLE_RATE) });

// Request shape for one ordered live dictation audio chunk.
const chunkRequestSchema = subjectRequestSchema.extend({
  seq: z.number().int().nonnegative().safe(),
  audio: z.string().min(1),
});

// Builds the authenticated live-dictation route group.
export function createDictationRouter(gatewayToken: string, sessions?: DictationSessions): Hono {
  const router = new Hono();
  const auth = createBearerAuthMiddleware(gatewayToken);

  router.post('/sessions', auth, async (c) => {
    const raw = await readJson(c);
    if (!raw.ok) return errorResponse(c, 'INVALID_REQUEST', 'Request body must be valid JSON', 400);
    const parsed = startRequestSchema.safeParse(raw.value);
    if (!parsed.success) return errorResponse(c, 'INVALID_REQUEST', 'Invalid request payload', 400);
    if (sessions === undefined) {
      return errorResponse(c, 'TRANSCRIPTION_UNAVAILABLE', 'Transcription is not available', 503);
    }
    const result = await sessions.create(parsed.data.subject);
    if (!result.ok) {
      return errorResponse(c, 'TRANSCRIPTION_UNAVAILABLE', 'Transcription is not available', 503);
    }
    return c.json(
      {
        ok: true,
        sessionId: result.sessionId,
        engine: 'parakeet' as const,
        maxSeconds: 120,
        chunkMaxSeconds: DICTATION_CHUNK_MAX_SECONDS,
      },
      201,
    );
  });

  router.post(
    '/sessions/:sessionId/chunks',
    auth,
    bodyLimit({
      maxSize: 90 * 1024,
      onError: (c) => errorResponse(c, 'INVALID_REQUEST', 'Audio chunk exceeds 2 seconds', 400),
    }),
    async (c) => {
      const raw = await readJson(c);
      if (!raw.ok)
        return errorResponse(c, 'INVALID_REQUEST', 'Request body must be valid JSON', 400);
      const parsed = chunkRequestSchema.safeParse(raw.value);
      if (!parsed.success)
        return errorResponse(c, 'INVALID_REQUEST', 'Invalid request payload', 400);
      const decoded = decodePcm16Base64(parsed.data.audio);
      if (!decoded.ok) {
        return errorResponse(c, 'INVALID_REQUEST', 'Invalid audio payload', 400);
      }
      if (decoded.samples.length > STT_SAMPLE_RATE * DICTATION_CHUNK_MAX_SECONDS) {
        return errorResponse(c, 'INVALID_REQUEST', 'Audio chunk exceeds 2 seconds', 400);
      }
      const result = await sessions?.chunk(
        c.req.param('sessionId'),
        parsed.data.subject,
        parsed.data.seq,
        decoded.samples,
      );
      if (result === undefined) {
        return errorResponse(c, 'DICTATION_SESSION_NOT_FOUND', 'Dictation session not found', 404);
      }
      if (!result.ok) {
        if (result.reason === 'not-found') {
          return errorResponse(
            c,
            'DICTATION_SESSION_NOT_FOUND',
            'Dictation session not found',
            404,
          );
        }
        if (result.reason === 'invalid') {
          return errorResponse(c, 'INVALID_REQUEST', 'Invalid sequence or audio chunk', 400);
        }
        return errorResponse(c, 'AUDIO_TOO_LONG', 'Audio exceeds the maximum duration', 413);
      }
      return c.json(result, 200);
    },
  );

  router.post('/sessions/:sessionId/finish', auth, async (c) => {
    const raw = await readJson(c);
    if (!raw.ok) return errorResponse(c, 'INVALID_REQUEST', 'Request body must be valid JSON', 400);
    const parsed = subjectRequestSchema.safeParse(raw.value);
    if (!parsed.success) return errorResponse(c, 'INVALID_REQUEST', 'Invalid request payload', 400);
    const result = await sessions?.finish(c.req.param('sessionId'), parsed.data.subject);
    if (result === undefined || !result.ok) {
      return errorResponse(c, 'DICTATION_SESSION_NOT_FOUND', 'Dictation session not found', 404);
    }
    return c.json(result, 200);
  });

  router.post('/sessions/:sessionId/cancel', auth, async (c) => {
    const raw = await readJson(c);
    if (!raw.ok) return errorResponse(c, 'INVALID_REQUEST', 'Request body must be valid JSON', 400);
    const parsed = subjectRequestSchema.safeParse(raw.value);
    if (!parsed.success) return errorResponse(c, 'INVALID_REQUEST', 'Invalid request payload', 400);
    await sessions?.cancel(c.req.param('sessionId'), parsed.data.subject);
    return c.json({ ok: true }, 200);
  });

  return router;
}

// Reads JSON while hiding parser details from HTTP responses.
async function readJson(c: Context): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

// Returns a closed gateway error response with its contract status.
function errorResponse(
  c: Context,
  code: GatewayErrorResponse['code'],
  message: string,
  status: 400 | 404 | 413 | 503,
) {
  const body: GatewayErrorResponse = { ok: false, code, message };
  return c.json(body, status);
}
