import { describe, expect, it, vi } from 'vitest';

import { gatewayErrorSchema } from '../contract';
import { encryptApiKey, generateGatewayKeyMaterial, loadPrivateKey } from '../crypto/keys';
import { transcriptionSuccessSchema } from '../stt/contract';
import { MAX_AUDIO_BYTES } from '../stt/pcm';
import type { cloudTranscribe } from '../stt/cloud-transcribe';
import type { Transcriber } from '../stt/transcriber';
import { createV1Router, type V1RoutesOptions } from './v1';

const material = generateGatewayKeyMaterial();
const key = loadPrivateKey(material.privateKeyPem);

/** Builds a base64 PCM16 payload with the given number of zero samples. */
function pcmBase64(sampleCount: number): string {
  return Buffer.alloc(sampleCount * 2).toString('base64');
}

/** Creates a router wired to the given transcriber and optional extra options. */
function createRouter(transcriber?: Transcriber, extra: Partial<V1RoutesOptions> = {}) {
  return createV1Router({
    gatewayToken: material.gatewayToken,
    privateKey: key.privateKey,
    keyFingerprint: key.keyFingerprint,
    transcriber,
    ...extra,
  });
}

/** Creates a fake transcriber resolving to the given text. */
function fakeTranscriber(text: string | Error): Transcriber {
  return {
    transcribe: vi.fn(async () => {
      if (text instanceof Error) {
        throw text;
      }
      return { text, language: 'es' as const };
    }),
    warmup: vi.fn(async () => undefined),
  };
}

/** Posts a raw body to the transcription route with a valid token. */
function post(
  router: ReturnType<typeof createRouter>,
  body: string,
  token = material.gatewayToken,
) {
  return router.request('/audio/transcriptions', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body,
  });
}

describe('POST /audio/transcriptions', () => {
  it('rejects requests without a valid bearer token', async () => {
    const response = await createRouter(fakeTranscriber('x')).request('/audio/transcriptions', {
      method: 'POST',
      body: '{}',
    });

    expect(response.status).toBe(401);
    expect(gatewayErrorSchema.parse(await response.json()).code).toBe('UNAUTHORIZED');
  });

  it('returns 503 TRANSCRIPTION_UNAVAILABLE when no transcriber is configured', async () => {
    const response = await post(
      createRouter(),
      JSON.stringify({ audio: pcmBase64(10), sampleRate: 16000 }),
    );

    expect(response.status).toBe(503);
    expect(gatewayErrorSchema.parse(await response.json()).code).toBe('TRANSCRIPTION_UNAVAILABLE');
  });

  it('returns 400 for malformed JSON', async () => {
    const response = await post(createRouter(fakeTranscriber('x')), '{nope');

    expect(response.status).toBe(400);
    expect(gatewayErrorSchema.parse(await response.json()).code).toBe('INVALID_REQUEST');
  });

  it.each([
    ['unsupported sample rate', { audio: pcmBase64(10), sampleRate: 44100 }],
    ['unknown field', { audio: pcmBase64(10), sampleRate: 16000, extra: true }],
    ['unsupported language', { audio: pcmBase64(10), sampleRate: 16000, language: 'fr' }],
    ['empty audio', { audio: '', sampleRate: 16000 }],
    ['invalid base64', { audio: 'not base64!', sampleRate: 16000 }],
    ['odd byte length', { audio: Buffer.alloc(3).toString('base64'), sampleRate: 16000 }],
  ])('returns 400 INVALID_REQUEST for %s', async (_name, payload) => {
    const transcriber = fakeTranscriber('x');
    const response = await post(createRouter(transcriber), JSON.stringify(payload));

    expect(response.status).toBe(400);
    expect(gatewayErrorSchema.parse(await response.json()).code).toBe('INVALID_REQUEST');
    expect(transcriber.transcribe).not.toHaveBeenCalled();
  });

  it('returns 400 when padding decodes to zero bytes', async () => {
    const response = await post(
      createRouter(fakeTranscriber('x')),
      JSON.stringify({ audio: '====', sampleRate: 16000 }),
    );

    expect(response.status).toBe(400);
  });

  it('returns 413 AUDIO_TOO_LONG when decoded audio exceeds 120 seconds', async () => {
    const response = await post(
      createRouter(fakeTranscriber('x')),
      JSON.stringify({ audio: pcmBase64(MAX_AUDIO_BYTES / 2 + 2), sampleRate: 16000 }),
    );

    expect(response.status).toBe(413);
    expect(gatewayErrorSchema.parse(await response.json()).code).toBe('AUDIO_TOO_LONG');
  });

  it('returns 413 AUDIO_TOO_LONG when the body exceeds the size limit', async () => {
    const response = await post(
      createRouter(fakeTranscriber('x')),
      JSON.stringify({ audio: 'A'.repeat(6_000_000), sampleRate: 16000 }),
    );

    expect(response.status).toBe(413);
    expect(gatewayErrorSchema.parse(await response.json()).code).toBe('AUDIO_TOO_LONG');
  });

  it('accepts audio of exactly 120 seconds', async () => {
    const response = await post(
      createRouter(fakeTranscriber('ok')),
      JSON.stringify({ audio: pcmBase64(MAX_AUDIO_BYTES / 2), sampleRate: 16000 }),
    );

    expect(response.status).toBe(200);
  });

  it('transcribes samples, forwards the language, and trims the text', async () => {
    const transcriber = fakeTranscriber('  hello world \n');
    const response = await post(
      createRouter(transcriber),
      JSON.stringify({ audio: pcmBase64(100), sampleRate: 16000, language: 'es' }),
    );

    expect(response.status).toBe(200);
    expect(transcriptionSuccessSchema.parse(await response.json())).toEqual({
      ok: true,
      text: 'hello world',
      language: 'es',
      engine: 'local',
    });
    const call = vi.mocked(transcriber.transcribe).mock.calls[0];
    expect(call?.[0]).toBeInstanceOf(Float32Array);
    expect(call?.[0]).toHaveLength(100);
    expect(call?.[1]).toBe('es');
  });

  it('returns an empty string when nothing was said', async () => {
    const response = await post(
      createRouter(fakeTranscriber('')),
      JSON.stringify({ audio: pcmBase64(10), sampleRate: 16000 }),
    );

    expect(await response.json()).toEqual({ ok: true, text: '', language: 'es', engine: 'local' });
  });

  it('returns 503 TRANSCRIPTION_UNAVAILABLE without leaking the engine error', async () => {
    const response = await post(
      createRouter(fakeTranscriber(new Error('secret stack /path/to/model'))),
      JSON.stringify({ audio: pcmBase64(10), sampleRate: 16000 }),
    );

    expect(response.status).toBe(503);
    const text = JSON.stringify(await response.json());
    expect(text).toContain('TRANSCRIPTION_UNAVAILABLE');
    expect(text).not.toContain('secret');
  });

  describe('with a provider', () => {
    const encryptedKey = encryptApiKey(material.publicKeyPem, 'sk-test-provider-key-123');
    const payload = (extra: object) =>
      JSON.stringify({ audio: pcmBase64(10), sampleRate: 16000, ...extra });

    it('transcribes with the provider and reports its engine', async () => {
      const cloud = vi.fn<typeof cloudTranscribe>(async () => ' cloud words ');
      const local = fakeTranscriber('local');
      const response = await post(
        createRouter(local, {
          cloudTranscribe: cloud,
          sttDefaults: { openaiModel: 'om', googleModel: 'gm' },
        }),
        payload({ provider: 'openai', encryptedKey, model: 'chat-model' }),
      );

      expect(await response.json()).toEqual({ ok: true, text: 'cloud words', engine: 'openai' });
      expect(local.transcribe).not.toHaveBeenCalled();
      expect(cloud.mock.calls[0]?.[0]).toMatchObject({
        provider: 'openai',
        apiKey: 'sk-test-provider-key-123',
        model: 'chat-model',
        defaults: { openaiModel: 'om', googleModel: 'gm' },
      });
    });

    it('falls back to local Whisper when the provider fails', async () => {
      const response = await post(
        createRouter(fakeTranscriber('local text'), {
          cloudTranscribe: vi.fn(async () => {
            throw new Error('nope');
          }),
          warn: vi.fn(),
        }),
        payload({ provider: 'google', encryptedKey }),
      );

      expect(await response.json()).toMatchObject({ text: 'local text', engine: 'local' });
    });

    it('uses the built-in model defaults when none are configured', async () => {
      const cloud = vi.fn<typeof cloudTranscribe>(async () => 'ok');
      await post(
        createRouter(undefined, { cloudTranscribe: cloud }),
        payload({ provider: 'openai', encryptedKey }),
      );

      expect(cloud.mock.calls[0]?.[0].defaults).toEqual({
        openaiModel: 'gpt-4o-mini-transcribe',
        googleModel: 'gemini-2.5-flash',
      });
    });

    it('returns 503 when the provider fails and local speech-to-text is disabled', async () => {
      const response = await post(
        createRouter(undefined, {
          cloudTranscribe: vi.fn(async () => {
            throw new Error('nope');
          }),
          warn: vi.fn(),
        }),
        payload({ provider: 'openai', encryptedKey }),
      );

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        ok: false,
        code: 'TRANSCRIPTION_UNAVAILABLE',
        message: 'Transcription is not available',
      });
    });

    it('rejects anthropic and unpaired provider fields with 400', async () => {
      for (const extra of [
        { provider: 'anthropic', encryptedKey },
        { provider: 'openai' },
        { encryptedKey },
      ]) {
        const response = await post(createRouter(fakeTranscriber('x')), payload(extra));
        expect(response.status).toBe(400);
      }
    });
  });
});

describe('live dictation availability', () => {
  it.each([
    { sttEnabled: true, sttEngine: 'whisper' as const },
    { sttEnabled: false, sttEngine: 'parakeet' as const },
  ])('returns 503 when live sessions are disabled by $sttEngine configuration', async (config) => {
    const response = await createRouter(undefined, config).request('/audio/dictation/sessions', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${material.gatewayToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ subject: 'user', sampleRate: 16000 }),
    });
    expect(response.status).toBe(503);
    expect(gatewayErrorSchema.parse(await response.json())).toMatchObject({
      ok: false,
      code: 'TRANSCRIPTION_UNAVAILABLE',
    });
  });
});
