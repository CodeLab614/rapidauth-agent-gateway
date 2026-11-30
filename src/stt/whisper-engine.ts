import { env, pipeline } from '@huggingface/transformers';

import { detectLanguage, type DetectionModel, type DetectionProcessor } from './detect-language';
import type { TranscribeFn, TranscriptionLanguage } from './transcriber';

// Whisper language names for each supported language code.
const WHISPER_LANGUAGES: Record<TranscriptionLanguage, string> = {
  en: 'english',
  es: 'spanish',
};

// Audio window length in seconds that Whisper decodes at once.
const CHUNK_LENGTH_SECONDS = 30;

// Overlap in seconds between consecutive chunks so words at the edges are not cut.
const STRIDE_LENGTH_SECONDS = 5;

// Parts of the loaded pipeline used for language detection.
interface DetectionParts {
  processor: DetectionProcessor;
  model: DetectionModel;
}

/**
 * Downloads (on first use) and loads a Whisper automatic-speech-recognition
 * pipeline from the model cache, returning a function that transcribes samples.
 */
export async function loadWhisperEngine(model: string, cacheDir: string): Promise<TranscribeFn> {
  env.cacheDir = cacheDir;
  const recognizer = await pipeline('automatic-speech-recognition', model);

  const parts = recognizer as unknown as DetectionParts;

  return async (samples, requested) => {
    const language = requested ?? (await detectLanguage(parts.processor, parts.model, samples));
    const output = await recognizer(samples, {
      task: 'transcribe',
      language: WHISPER_LANGUAGES[language],
      chunk_length_s: CHUNK_LENGTH_SECONDS,
      stride_length_s: STRIDE_LENGTH_SECONDS,
    });
    const result = Array.isArray(output) ? output[0] : output;
    return { text: result?.text ?? '', language };
  };
}
