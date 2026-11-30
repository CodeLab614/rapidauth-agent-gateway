import { describe, expect, it, vi } from 'vitest';

import {
  createParakeetEngine,
  decodeParakeetSegment,
  loadParakeetNativeApi,
  resolveParakeetEngineDependencies,
  type ParakeetNativeApi,
  type ParakeetRecognizer,
} from './parakeet-engine';
import type { ParakeetVad } from './parakeet-segmenter';
import { ensureParakeetModels } from './parakeet-models';

// Builds a fake offline recognizer with a supplied result language.
function makeRecognizer(lang: string): ParakeetRecognizer {
  const stream = { acceptWaveform: vi.fn() };
  return {
    createStream: () => stream,
    decodeAsync: vi.fn(async () => ({ text: ' hola ', lang })),
  };
}

describe('decodeParakeetSegment', () => {
  it('decodes mono 16 kHz samples and returns a recognized supported language', async () => {
    const recognizer = makeRecognizer('es');
    const samples = new Float32Array([0.1, 0.2]);

    await expect(decodeParakeetSegment(recognizer, samples)).resolves.toEqual({
      text: ' hola ',
      language: 'es',
    });
    expect(recognizer.createStream().acceptWaveform).toHaveBeenCalledWith({
      sampleRate: 16000,
      samples,
    });
  });

  it('omits the language when sherpa-onnx does not return a supported code', async () => {
    await expect(decodeParakeetSegment(makeRecognizer('fr'), new Float32Array(1))).resolves.toEqual(
      {
        text: ' hola ',
      },
    );
  });
});

describe('createParakeetEngine', () => {
  it('resolves default and injected loaders without starting model downloads', () => {
    const defaults = resolveParakeetEngineDependencies({});
    expect(defaults.loadModels).toBe(ensureParakeetModels);
    expect(defaults.loadApi).toBe(loadParakeetNativeApi);

    const loadModels = vi.fn<typeof ensureParakeetModels>();
    const loadApi = vi.fn(() => ({}) as ParakeetNativeApi);
    expect(resolveParakeetEngineDependencies({ loadModels, loadApi })).toEqual({
      loadModels,
      loadApi,
    });
  });

  it('loads the installed native API without loading model files', () => {
    const api = loadParakeetNativeApi();

    expect(api.OfflineRecognizer).toEqual(expect.any(Function));
    expect(api.Vad).toEqual(expect.any(Function));
    expect(api.CircularBuffer).toEqual(expect.any(Function));
  });

  it('shares one lazy native runtime between warmup, complete transcription, and live decoding', async () => {
    const recognizer = makeRecognizer('en');
    const vad: ParakeetVad = {
      acceptWaveform: vi.fn(),
      isDetected: () => false,
      isEmpty: () => true,
      front: () => ({ samples: new Float32Array(), start: 0 }),
      pop: vi.fn(),
      flush: vi.fn(),
    };
    class FakeVad {
      constructor() {
        return vad;
      }
    }
    class FakeCircularBuffer {
      private samples = new Float32Array();
      push(samples: Float32Array) {
        this.samples = Float32Array.from([...this.samples, ...samples]);
      }
      size() {
        return this.samples.length;
      }
      head() {
        return 0;
      }
      get(start: number, count: number) {
        return this.samples.slice(start, start + count);
      }
      pop(count: number) {
        this.samples = this.samples.slice(count);
      }
    }
    const api: ParakeetNativeApi = {
      OfflineRecognizer: class {
        constructor() {
          return recognizer;
        }
      } as unknown as ParakeetNativeApi['OfflineRecognizer'],
      Vad: FakeVad as unknown as ParakeetNativeApi['Vad'],
      CircularBuffer: FakeCircularBuffer,
    };
    const loadModels = vi.fn(async () => ({
      encoder: 'enc',
      decoder: 'dec',
      joiner: 'join',
      tokens: 'tokens',
      vad: 'vad',
    }));
    const loadApi = vi.fn(() => api);
    const engine = createParakeetEngine('/cache', { loadModels, loadApi });

    await engine.warmup();
    await expect(engine.transcriber.transcribe(new Float32Array([0.1]))).resolves.toMatchObject({
      text: ' hola ',
      language: 'en',
    });
    await expect(engine.transcribeSegment(new Float32Array([0.2]))).resolves.toMatchObject({
      text: ' hola ',
      language: 'en',
    });
    expect(await engine.createSegmenter()).toBeDefined();
    expect(loadModels).toHaveBeenCalledOnce();
    expect(loadApi).toHaveBeenCalledOnce();
  });

  it('retries model loading after warmup failure', async () => {
    const api = {
      OfflineRecognizer: class {
        constructor() {
          return makeRecognizer('es');
        }
      } as unknown as ParakeetNativeApi['OfflineRecognizer'],
    } as unknown as ParakeetNativeApi;
    const loadModels = vi
      .fn()
      .mockRejectedValueOnce(new Error('download failed'))
      .mockResolvedValue({
        encoder: 'enc',
        decoder: 'dec',
        joiner: 'join',
        tokens: 'tokens',
        vad: 'vad',
      });
    const engine = createParakeetEngine('/cache', { loadModels, loadApi: () => api });

    await expect(engine.warmup()).rejects.toThrow('download failed');
    await expect(engine.warmup()).resolves.toBeUndefined();
    expect(loadModels).toHaveBeenCalledTimes(2);
  });

  it('serializes complete and live segment decoding through one queue', async () => {
    let activeDecodes = 0;
    let maximumActiveDecodes = 0;
    const recognizer: ParakeetRecognizer = {
      createStream: () => ({ acceptWaveform: vi.fn() }),
      decodeAsync: async () => {
        activeDecodes += 1;
        maximumActiveDecodes = Math.max(maximumActiveDecodes, activeDecodes);
        await new Promise((resolve) => setTimeout(resolve, 10));
        activeDecodes -= 1;
        return { text: 'speech', lang: 'en' };
      },
    };
    const api: ParakeetNativeApi = {
      OfflineRecognizer: class {
        constructor() {
          return recognizer;
        }
      } as unknown as ParakeetNativeApi['OfflineRecognizer'],
      Vad: class {} as unknown as ParakeetNativeApi['Vad'],
      CircularBuffer: class {} as unknown as ParakeetNativeApi['CircularBuffer'],
    };
    const engine = createParakeetEngine('/cache', {
      loadModels: async () => ({
        encoder: 'enc',
        decoder: 'dec',
        joiner: 'join',
        tokens: 'tokens',
        vad: 'vad',
      }),
      loadApi: () => api,
    });

    await Promise.all([
      engine.transcriber.transcribe(new Float32Array([0.1])),
      engine.transcribeSegment(new Float32Array([0.2])),
    ]);

    expect(maximumActiveDecodes).toBe(1);
  });

  it('continues decoding after a recognizer error', async () => {
    const recognizer: ParakeetRecognizer = {
      createStream: () => ({ acceptWaveform: vi.fn() }),
      decodeAsync: vi
        .fn()
        .mockRejectedValueOnce(new Error('decode failed'))
        .mockResolvedValue({ text: 'recovered', lang: 'en' }),
    };
    const api: ParakeetNativeApi = {
      OfflineRecognizer: class {
        constructor() {
          return recognizer;
        }
      } as unknown as ParakeetNativeApi['OfflineRecognizer'],
      Vad: class {} as unknown as ParakeetNativeApi['Vad'],
      CircularBuffer: class {} as unknown as ParakeetNativeApi['CircularBuffer'],
    };
    const engine = createParakeetEngine('/cache', {
      loadModels: async () => ({
        encoder: 'enc',
        decoder: 'dec',
        joiner: 'join',
        tokens: 'tokens',
        vad: 'vad',
      }),
      loadApi: () => api,
    });

    await expect(engine.transcribeSegment(new Float32Array([0.1]))).rejects.toThrow(
      'decode failed',
    );
    await expect(engine.transcribeSegment(new Float32Array([0.2]))).resolves.toEqual({
      text: 'recovered',
      language: 'en',
    });
  });
});
