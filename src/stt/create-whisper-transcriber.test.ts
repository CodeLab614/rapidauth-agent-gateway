import { describe, expect, it, vi } from 'vitest';

const { loadMock } = vi.hoisted(() => ({ loadMock: vi.fn() }));

vi.mock('./whisper-engine', () => ({ loadWhisperEngine: loadMock }));

import { createWhisperTranscriber } from './create-whisper-transcriber';

describe('createWhisperTranscriber', () => {
  it('lazily loads the configured model on first use', async () => {
    loadMock.mockResolvedValue(async () => ({ text: 'spoken', language: 'en' }));
    const transcriber = createWhisperTranscriber({ model: 'm', cacheDir: '/c' });

    expect(loadMock).not.toHaveBeenCalled();
    expect(await transcriber.transcribe(new Float32Array(1))).toEqual({
      text: 'spoken',
      language: 'en',
    });
    expect(loadMock).toHaveBeenCalledWith('m', '/c');
  });
});
