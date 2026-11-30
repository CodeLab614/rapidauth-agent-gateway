import { createLazyTranscriber, type Transcriber } from './transcriber';
import { loadWhisperEngine } from './whisper-engine';

// Settings for the local Whisper transcriber.
export interface WhisperTranscriberOptions {
  model: string;
  cacheDir: string;
}

/**
 * Creates the production transcriber: a lazy, serialized local Whisper model.
 */
export function createWhisperTranscriber(options: WhisperTranscriberOptions): Transcriber {
  return createLazyTranscriber(() => loadWhisperEngine(options.model, options.cacheDir));
}
