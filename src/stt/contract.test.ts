import { describe, expect, it } from 'vitest';

import { transcriptionRequestSchema, transcriptionSuccessSchema } from './contract';

describe('transcriptionRequestSchema', () => {
  it('accepts valid payloads with and without a language', () => {
    expect(transcriptionRequestSchema.safeParse({ audio: 'AAAA', sampleRate: 16000 }).success).toBe(
      true,
    );
    expect(
      transcriptionRequestSchema.safeParse({ audio: 'AAAA', sampleRate: 16000, language: 'en' })
        .success,
    ).toBe(true);
  });

  it('rejects other sample rates, languages, empty audio, and extra keys', () => {
    for (const payload of [
      { audio: 'AAAA', sampleRate: 8000 },
      { audio: 'AAAA', sampleRate: 16000, language: 'de' },
      { audio: '', sampleRate: 16000 },
      { audio: 'AAAA', sampleRate: 16000, extra: 1 },
    ]) {
      expect(transcriptionRequestSchema.safeParse(payload).success).toBe(false);
    }
  });
});

describe('transcriptionSuccessSchema', () => {
  it('allows empty text and requires the engine', () => {
    expect(transcriptionSuccessSchema.parse({ ok: true, text: '', engine: 'local' })).toEqual({
      ok: true,
      text: '',
      engine: 'local',
    });
    expect(transcriptionSuccessSchema.safeParse({ ok: true, text: '' }).success).toBe(false);
  });
});
