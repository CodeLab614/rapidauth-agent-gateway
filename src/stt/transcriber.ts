// Spoken languages the dictation endpoint can transcribe.
export type TranscriptionLanguage = 'en' | 'es';

// Languages tried when detecting the spoken language, tied to the supported codes.
export const DETECTABLE_LANGUAGES: readonly TranscriptionLanguage[] = ['en', 'es'];

// Text and language produced by one transcription.
export interface TranscriptionResult {
  text: string;
  language?: TranscriptionLanguage;
}

// Engine-agnostic speech-to-text transcriber so routes can run against a fake in tests.
export interface Transcriber {
  /**
   * Transcribes mono 16 kHz samples in the range [-1, 1]. Uses the given language
   * or, when omitted, detects it, and reports the language that was used.
   */
  transcribe(samples: Float32Array, language?: TranscriptionLanguage): Promise<TranscriptionResult>;
  /**
   * Starts loading the model in the background without blocking the caller.
   */
  warmup(): Promise<void>;
}

// Runs inference on already loaded model resources.
export type TranscribeFn = (
  samples: Float32Array,
  language?: TranscriptionLanguage,
) => Promise<TranscriptionResult>;

// Loads the model resources and resolves to the inference function.
export type TranscribeLoader = () => Promise<TranscribeFn>;

/**
 * Wraps a model loader in a lazy singleton transcriber. The load promise is
 * memoized and cleared on failure so a later request can retry, and inference
 * calls run one at a time so concurrent requests do not overload the CPU.
 */
export function createLazyTranscriber(load: TranscribeLoader): Transcriber {
  let loading: Promise<TranscribeFn> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const getEngine = (): Promise<TranscribeFn> => {
    if (loading === null) {
      const attempt = load();
      loading = attempt;
      attempt.catch(() => {
        loading = null;
      });
    }
    return loading;
  };

  return {
    transcribe(samples, language) {
      const run = queue.then(async () => (await getEngine())(samples, language));
      queue = run.catch(() => undefined);
      return run;
    },
    async warmup() {
      await getEngine();
    },
  };
}
