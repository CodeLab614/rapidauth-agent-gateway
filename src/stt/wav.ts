// Size in bytes of a canonical PCM WAV header.
const WAV_HEADER_BYTES = 44;

// Sample rate in Hz written into the WAV header.
const WAV_SAMPLE_RATE = 16000;

// Bytes per sample for signed 16-bit mono PCM.
const WAV_BYTES_PER_SAMPLE = 2;

/**
 * Wraps raw little-endian signed 16-bit mono 16 kHz PCM in a canonical 44-byte
 * WAV header so providers that accept audio files can read it.
 */
export function pcm16ToWav(pcm: Uint8Array): Buffer {
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(WAV_SAMPLE_RATE, 24);
  header.writeUInt32LE(WAV_SAMPLE_RATE * WAV_BYTES_PER_SAMPLE, 28);
  header.writeUInt16LE(WAV_BYTES_PER_SAMPLE, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
