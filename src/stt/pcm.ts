// Sample rate in Hz required for dictation audio.
export const STT_SAMPLE_RATE = 16000;

// Maximum dictation length in seconds.
export const MAX_AUDIO_SECONDS = 120;

// Bytes per signed 16-bit PCM sample.
const BYTES_PER_SAMPLE = 2;

// Maximum decoded PCM size in bytes (120 s of 16 kHz mono PCM16).
export const MAX_AUDIO_BYTES = STT_SAMPLE_RATE * BYTES_PER_SAMPLE * MAX_AUDIO_SECONDS;

// Maximum request body size in bytes: base64 inflates by 4/3, plus headroom for the JSON envelope, encrypted key and model.
export const MAX_AUDIO_BODY_BYTES = Math.ceil(MAX_AUDIO_BYTES / 3) * 4 + 8192;

// Matches base64 characters with up to two trailing padding characters.
const BASE64_CHARS_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

// Largest positive signed 16-bit value plus one, used to normalize samples.
const INT16_SCALE = 32768;

// Outcome of decoding a base64 PCM16 payload.
export type PcmDecodeResult =
  { ok: true; samples: Float32Array; pcm: Buffer } | { ok: false; reason: 'invalid' | 'too-long' };

/**
 * Decodes base64 little-endian signed 16-bit mono PCM into Float32 samples in
 * [-1, 1], rejecting malformed base64, empty or odd-length audio and audio
 * longer than the maximum duration.
 */
export function decodePcm16Base64(audio: string): PcmDecodeResult {
  if (audio.length === 0 || audio.length % 4 !== 0 || !BASE64_CHARS_PATTERN.test(audio)) {
    return { ok: false, reason: 'invalid' };
  }

  const bytes = Buffer.from(audio, 'base64');
  if (bytes.length > MAX_AUDIO_BYTES) {
    return { ok: false, reason: 'too-long' };
  }
  if (bytes.length === 0 || bytes.length % BYTES_PER_SAMPLE !== 0) {
    return { ok: false, reason: 'invalid' };
  }

  const samples = new Float32Array(bytes.length / BYTES_PER_SAMPLE);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = bytes.readInt16LE(i * BYTES_PER_SAMPLE) / INT16_SCALE;
  }
  return { ok: true, samples, pcm: bytes };
}
