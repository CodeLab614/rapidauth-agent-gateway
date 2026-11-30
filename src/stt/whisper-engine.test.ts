import { beforeEach, describe, expect, it, vi } from 'vitest';

const { pipelineMock, envMock } = vi.hoisted(() => ({
  pipelineMock: vi.fn(),
  envMock: { cacheDir: null as string | null },
}));

const { detectMock } = vi.hoisted(() => ({ detectMock: vi.fn() }));

vi.mock('@huggingface/transformers', () => ({ pipeline: pipelineMock, env: envMock }));
vi.mock('./detect-language', () => ({ detectLanguage: detectMock }));

import { loadWhisperEngine } from './whisper-engine';

const samples = new Float32Array([0, 0.5]);

describe('loadWhisperEngine', () => {
  beforeEach(() => {
    pipelineMock.mockReset();
    detectMock.mockReset();
    envMock.cacheDir = null;
  });

  it('sets the cache dir, loads the ASR pipeline, and maps the language', async () => {
    const recognizer = Object.assign(
      vi.fn(async () => ({ text: ' hola ' })),
      { processor: 'proc', model: 'mdl' },
    );
    pipelineMock.mockResolvedValue(recognizer);

    const transcribe = await loadWhisperEngine('model/id', '/cache');
    const text = await transcribe(samples, 'es');

    expect(envMock.cacheDir).toBe('/cache');
    expect(pipelineMock).toHaveBeenCalledWith('automatic-speech-recognition', 'model/id');
    expect(recognizer).toHaveBeenCalledWith(samples, {
      task: 'transcribe',
      language: 'spanish',
      chunk_length_s: 30,
      stride_length_s: 5,
    });
    expect(text).toEqual({ text: ' hola ', language: 'es' });
    expect(detectMock).not.toHaveBeenCalled();
  });

  it('detects the language when none is requested and reads array outputs', async () => {
    const recognizer = Object.assign(
      vi.fn(async () => [{ text: 'hola' }]),
      { processor: 'proc', model: 'mdl' },
    );
    pipelineMock.mockResolvedValue(recognizer);
    detectMock.mockResolvedValue('es');

    const transcribe = await loadWhisperEngine('m', '/c');

    expect(await transcribe(samples)).toEqual({ text: 'hola', language: 'es' });
    expect(detectMock).toHaveBeenCalledWith('proc', 'mdl', samples);
    expect(recognizer).toHaveBeenCalledWith(samples, {
      task: 'transcribe',
      language: 'spanish',
      chunk_length_s: 30,
      stride_length_s: 5,
    });
  });

  it('returns an empty string when the pipeline yields no output', async () => {
    pipelineMock.mockResolvedValue(vi.fn(async () => []));

    const transcribe = await loadWhisperEngine('m', '/c');

    expect(await transcribe(samples, 'en')).toEqual({ text: '', language: 'en' });
  });

  it('propagates load failures', async () => {
    pipelineMock.mockRejectedValue(new Error('offline'));

    await expect(loadWhisperEngine('m', '/c')).rejects.toThrow('offline');
  });
});
