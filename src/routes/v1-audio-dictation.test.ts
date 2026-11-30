import { describe, expect, it, vi } from 'vitest';

import { generateGatewayKeyMaterial } from '../crypto/keys';
import { createDictationRouter } from './v1-audio-dictation';
import type { DictationSessions } from '../stt/dictation-sessions';

const material = generateGatewayKeyMaterial();
const headers = {
  authorization: `Bearer ${material.gatewayToken}`,
  'content-type': 'application/json',
};

function fakeSessions(): DictationSessions {
  return {
    create: vi.fn(async () => ({ ok: true as const, sessionId: 'session-id' })),
    chunk: vi.fn(async () => ({ ok: true as const, seq: 0, partial: 'draft', finals: ['final'] })),
    finish: vi.fn(async () => ({ ok: true as const, finals: ['last'], text: 'final last' })),
    cancel: vi.fn(async () => ({ ok: true as const })),
  };
}

function pcmBase64(samples: number) {
  return Buffer.alloc(samples * 2).toString('base64');
}

describe('live dictation routes', () => {
  it('requires bearer authentication and rejects malformed JSON and request schemas', async () => {
    const router = createDictationRouter(material.gatewayToken, fakeSessions());
    const unauth = await router.request('/sessions', { method: 'POST', body: '{}' });
    expect(unauth.status).toBe(401);
    expect(await unauth.json()).toMatchObject({ code: 'UNAUTHORIZED' });

    const malformed = await router.request('/sessions', {
      method: 'POST',
      headers,
      body: '{',
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ code: 'INVALID_REQUEST' });

    const invalid = await router.request('/sessions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: '', sampleRate: 44100 }),
    });
    expect(invalid.status).toBe(400);
    const invalidChunkSchema = await router.request('/sessions/s/chunks', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user', seq: -1, audio: pcmBase64(10) }),
    });
    expect(invalidChunkSchema.status).toBe(400);
  });

  it('starts, streams ordered PCM chunks, finishes, and cancels', async () => {
    const sessions = fakeSessions();
    const router = createDictationRouter(material.gatewayToken, sessions);
    const started = await router.request('/sessions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user-1', sampleRate: 16000 }),
    });
    expect(started.status).toBe(201);
    expect(await started.json()).toEqual({
      ok: true,
      sessionId: 'session-id',
      engine: 'parakeet',
      maxSeconds: 120,
      chunkMaxSeconds: 2,
    });

    const chunk = await router.request('/sessions/session-id/chunks', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user-1', seq: 0, audio: pcmBase64(3200) }),
    });
    expect(chunk.status).toBe(200);
    expect(await chunk.json()).toEqual({ ok: true, seq: 0, partial: 'draft', finals: ['final'] });

    const finish = await router.request('/sessions/session-id/finish', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user-1' }),
    });
    expect(finish.status).toBe(200);
    expect(await finish.json()).toEqual({ ok: true, finals: ['last'], text: 'final last' });

    const cancel = await router.request('/sessions/session-id/cancel', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user-1' }),
    });
    expect(cancel.status).toBe(200);
    expect(await cancel.json()).toEqual({ ok: true });
  });

  it('returns closed errors for unavailable starts, invalid audio, sequence, missing session and session cap', async () => {
    const unavailable = createDictationRouter(material.gatewayToken);
    const unavailableResponse = await unavailable.request('/sessions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user', sampleRate: 16000 }),
    });
    expect(unavailableResponse.status).toBe(503);
    expect(await unavailableResponse.json()).toMatchObject({ code: 'TRANSCRIPTION_UNAVAILABLE' });
    const malformedChunk = await unavailable.request('/sessions/s/chunks', {
      method: 'POST',
      headers,
      body: '{',
    });
    expect(malformedChunk.status).toBe(400);
    const malformedFinish = await unavailable.request('/sessions/s/finish', {
      method: 'POST',
      headers,
      body: '{',
    });
    expect(malformedFinish.status).toBe(400);
    const invalidFinish = await unavailable.request('/sessions/s/finish', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: '' }),
    });
    expect(invalidFinish.status).toBe(400);
    const malformedCancel = await unavailable.request('/sessions/s/cancel', {
      method: 'POST',
      headers,
      body: '{',
    });
    expect(malformedCancel.status).toBe(400);
    const unavailableChunk = await unavailable.request('/sessions/s/chunks', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user', seq: 0, audio: pcmBase64(10) }),
    });
    expect(unavailableChunk.status).toBe(404);
    const unavailableFinish = await unavailable.request('/sessions/s/finish', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user' }),
    });
    expect(unavailableFinish.status).toBe(404);
    const unavailableCancel = await unavailable.request('/sessions/s/cancel', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user' }),
    });
    expect(unavailableCancel.status).toBe(200);

    const sessions = fakeSessions();
    sessions.create = vi.fn(async () => ({ ok: false as const, reason: 'unavailable' as const }));
    sessions.chunk = vi
      .fn()
      .mockResolvedValueOnce({ ok: false as const, reason: 'invalid' as const })
      .mockResolvedValueOnce({ ok: false as const, reason: 'too-long' as const })
      .mockResolvedValueOnce({ ok: false as const, reason: 'not-found' as const });
    const router = createDictationRouter(material.gatewayToken, sessions);
    const capped = await router.request('/sessions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user', sampleRate: 16000 }),
    });
    expect(capped.status).toBe(503);

    const invalidAudio = await router.request('/sessions/s/chunks', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user', seq: 0, audio: '??' }),
    });
    expect(invalidAudio.status).toBe(400);
    const tooLargeChunk = await router.request('/sessions/s/chunks', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user', seq: 0, audio: pcmBase64(32001) }),
    });
    expect(tooLargeChunk.status).toBe(400);
    const oversizedBody = await unavailable.request('/sessions/s/chunks', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user', seq: 0, audio: pcmBase64(35000) }),
    });
    expect(oversizedBody.status).toBe(400);

    for (const [expected, code] of [
      [400, 'INVALID_REQUEST'],
      [413, 'AUDIO_TOO_LONG'],
      [404, 'DICTATION_SESSION_NOT_FOUND'],
    ] as const) {
      const response = await router.request('/sessions/s/chunks', {
        method: 'POST',
        headers,
        body: JSON.stringify({ subject: 'user', seq: 0, audio: pcmBase64(10) }),
      });
      expect(response.status).toBe(expected);
      expect(await response.json()).toMatchObject({ code });
    }
  });

  it('hides missing sessions on finish and validates cancellation payloads', async () => {
    const sessions = fakeSessions();
    sessions.finish = vi.fn(async () => ({ ok: false as const, reason: 'not-found' as const }));
    const router = createDictationRouter(material.gatewayToken, sessions);
    const finish = await router.request('/sessions/missing/finish', {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'user' }),
    });
    expect(finish.status).toBe(404);
    expect(await finish.json()).toMatchObject({ code: 'DICTATION_SESSION_NOT_FOUND' });
    const invalidCancel = await router.request('/sessions/missing/cancel', {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(invalidCancel.status).toBe(400);
  });
});
