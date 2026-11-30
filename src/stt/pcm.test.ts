import { describe, expect, it } from 'vitest';

import { decodePcm16Base64, MAX_AUDIO_BODY_BYTES, MAX_AUDIO_BYTES } from './pcm';

describe('decodePcm16Base64', () => {
  it('converts little-endian PCM16 into normalized Float32 samples', () => {
    const buffer = Buffer.alloc(8);
    buffer.writeInt16LE(0, 0);
    buffer.writeInt16LE(16384, 2);
    buffer.writeInt16LE(-32768, 4);
    buffer.writeInt16LE(32767, 6);

    const result = decodePcm16Base64(buffer.toString('base64'));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Array.from(result.samples)).toEqual([0, 0.5, -1, 32767 / 32768]);
      expect(result.pcm.equals(buffer)).toBe(true);
    }
  });

  it.each(['', 'abc', 'not base64!', 'AAAA====', '===='])('rejects invalid payload %j', (audio) => {
    expect(decodePcm16Base64(audio)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('rejects odd byte lengths', () => {
    expect(decodePcm16Base64(Buffer.alloc(3).toString('base64'))).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('rejects audio longer than the maximum duration', () => {
    expect(decodePcm16Base64(Buffer.alloc(MAX_AUDIO_BYTES + 2).toString('base64'))).toEqual({
      ok: false,
      reason: 'too-long',
    });
  });

  it('sizes the body limit to fit the maximum base64 payload', () => {
    expect(MAX_AUDIO_BODY_BYTES).toBeGreaterThan(Math.ceil((MAX_AUDIO_BYTES * 4) / 3));
  });
});
