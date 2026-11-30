import { createRequire } from 'node:module';

import {
  createLazyTranscriber,
  type Transcriber,
  type TranscriptionLanguage,
  type TranscriptionResult,
} from './transcriber';
import { ensureParakeetModels, type ParakeetModelPaths } from './parakeet-models';
import {
  createParakeetSegmenter,
  type ParakeetCircularBuffer,
  type ParakeetSegmenter,
  type ParakeetVad,
} from './parakeet-segmenter';

// Sherpa offline stream that accepts PCM samples.
export interface ParakeetStream {
  acceptWaveform(input: { sampleRate: number; samples: Float32Array }): void;
}

// Sherpa result fields used by Parakeet v3.
export interface ParakeetRecognizerResult {
  text: string;
  lang?: string;
}

// Sherpa offline recognizer API used by this engine.
export interface ParakeetRecognizer {
  createStream(): ParakeetStream;
  decodeAsync(stream: ParakeetStream): Promise<ParakeetRecognizerResult>;
}

// Minimal Sherpa constructors used by the engine and live segmenter.
// Constructors exposed by the native sherpa-onnx-node addon.
export interface ParakeetNativeApi {
  OfflineRecognizer: new (config: Record<string, unknown>) => ParakeetRecognizer;
  Vad: new (config: Record<string, unknown>, bufferSizeInSeconds: number) => ParakeetVad;
  CircularBuffer: new (capacity: number) => ParakeetCircularBuffer;
}

// Injectable loaders make the native runtime testable without loading native libraries.
export interface ParakeetEngineDependencies {
  loadModels?: typeof ensureParakeetModels;
  loadApi?: () => ParakeetNativeApi;
}

/**
 * Resolves injectable loaders without invoking the model cache or native addon.
 */
export function resolveParakeetEngineDependencies(
  dependencies: ParakeetEngineDependencies,
): Required<ParakeetEngineDependencies> {
  return {
    loadModels: dependencies.loadModels ?? ensureParakeetModels,
    loadApi: dependencies.loadApi ?? loadParakeetNativeApi,
  };
}

/**
 * Loads the native addon only when the Parakeet engine is selected.
 */
export function loadParakeetNativeApi(): ParakeetNativeApi {
  const require = createRequire(import.meta.url);
  return require('sherpa-onnx-node') as ParakeetNativeApi;
}

// Loaded native package and recognizer paths shared by all sessions.
interface ParakeetRuntime {
  api: ParakeetNativeApi;
  models: ParakeetModelPaths;
  recognizer: ParakeetRecognizer;
}

// Production engine capabilities used by the full and live transcription paths.
export interface ParakeetEngine {
  transcriber: Transcriber;
  warmup(): Promise<void>;
  createSegmenter(): Promise<ParakeetSegmenter>;
  transcribeSegment(samples: Float32Array): Promise<TranscriptionResult>;
}

// Loads the native addon only when the selected STT engine is Parakeet.
async function loadParakeetRuntime(
  cacheDir: string,
  loadModels: typeof ensureParakeetModels,
  loadApi: () => ParakeetNativeApi,
): Promise<ParakeetRuntime> {
  const api = loadApi();
  const models = await loadModels(cacheDir);
  const recognizer = new api.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: models.encoder, decoder: models.decoder, joiner: models.joiner },
      tokens: models.tokens,
      numThreads: 2,
      provider: 'cpu',
      modelType: 'nemo_transducer',
    },
  });
  return { api, models, recognizer };
}

/**
 * Decodes one mono 16 kHz audio segment with a loaded Parakeet recognizer.
 */
export async function decodeParakeetSegment(
  recognizer: ParakeetRecognizer,
  samples: Float32Array,
): Promise<TranscriptionResult> {
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: 16000, samples });
  const result = await recognizer.decodeAsync(stream);
  const language: TranscriptionLanguage | undefined =
    result.lang === 'en' || result.lang === 'es' ? result.lang : undefined;
  return language === undefined ? { text: result.text } : { text: result.text, language };
}

/**
 * Creates a lazy Parakeet engine shared by complete recordings and live sessions.
 */
export function createParakeetEngine(
  cacheDir: string,
  dependencies: ParakeetEngineDependencies = {},
): ParakeetEngine {
  const { loadModels, loadApi } = resolveParakeetEngineDependencies(dependencies);
  let runtimePromise: Promise<ParakeetRuntime> | null = null;
  const getRuntime = (): Promise<ParakeetRuntime> => {
    if (runtimePromise === null) {
      const pending = loadParakeetRuntime(cacheDir, loadModels, loadApi);
      runtimePromise = pending;
      pending.catch(() => {
        runtimePromise = null;
      });
    }
    return runtimePromise;
  };
  let decodeQueue: Promise<unknown> = Promise.resolve();
  const decode = (samples: Float32Array): Promise<TranscriptionResult> => {
    const run = decodeQueue.then(async () =>
      decodeParakeetSegment((await getRuntime()).recognizer, samples),
    );
    decodeQueue = run.catch(() => undefined);
    return run;
  };
  const transcriber = createLazyTranscriber(async () => async (samples) => decode(samples));
  return {
    transcriber,
    async warmup() {
      await getRuntime();
    },
    async createSegmenter() {
      const runtime = await getRuntime();
      const vad = new runtime.api.Vad(
        {
          sileroVad: {
            model: runtime.models.vad,
            threshold: 0.5,
            minSpeechDuration: 0.25,
            minSilenceDuration: 0.45,
            maxSpeechDuration: 30,
            windowSize: 512,
          },
          sampleRate: 16000,
          numThreads: 1,
          provider: 'cpu',
        },
        120,
      );
      return createParakeetSegmenter(vad, new runtime.api.CircularBuffer(16000 * 3));
    },
    transcribeSegment(samples) {
      return decode(samples);
    },
  };
}
