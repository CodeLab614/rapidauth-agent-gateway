import { Tensor } from '@huggingface/transformers';

import { DETECTABLE_LANGUAGES, type TranscriptionLanguage } from './transcriber';

// Longest audio window in samples (30 s at 16 kHz) that Whisper encodes at once.
const DETECTION_WINDOW_SAMPLES = 30 * 16000;

// Minimal view of the Whisper processor needed for detection.
export interface DetectionProcessor {
  (audio: Float32Array): Promise<{ input_features: unknown }>;
}

// Minimal view of the Whisper model needed for detection.
export interface DetectionModel {
  generation_config: {
    decoder_start_token_id: number;
    lang_to_id: Record<string, number>;
  };
  forward(inputs: Record<string, unknown>): Promise<{ logits: { data: ArrayLike<number> } }>;
}

/**
 * Detects the spoken language by running one decoder step after
 * `<|startoftranscript|>` and picking the candidate language token with the
 * highest logit, because transformers.js defaults to English when none is set.
 */
export async function detectLanguage(
  processor: DetectionProcessor,
  model: DetectionModel,
  samples: Float32Array,
): Promise<TranscriptionLanguage> {
  const { input_features: inputFeatures } = await processor(
    samples.subarray(0, DETECTION_WINDOW_SAMPLES),
  );
  const { decoder_start_token_id: startId, lang_to_id: langToId } = model.generation_config;
  const decoderInputIds = new Tensor('int64', BigInt64Array.of(BigInt(startId)), [1, 1]);
  const { logits } = await model.forward({
    input_features: inputFeatures,
    decoder_input_ids: decoderInputIds,
  });

  let best = DETECTABLE_LANGUAGES[0] as TranscriptionLanguage;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const language of DETECTABLE_LANGUAGES) {
    const score = logits.data[langToId[`<|${language}|>`] as number] as number;
    if (score > bestScore) {
      best = language;
      bestScore = score;
    }
  }
  return best;
}
