import type { KeyObject } from 'node:crypto';

import { decryptApiKey } from '../crypto/keys';
import { cloudTranscribe, type CloudModelDefaults, type SttProvider } from './cloud-transcribe';
import type { Transcriber, TranscriptionLanguage } from './transcriber';

// Engine that produced a transcription.
export type SttEngine = SttProvider | 'local';

// Dependencies used to dictate audio with a provider first and local Whisper as fallback.
export interface DictationDeps {
  privateKey: KeyObject;
  local?: Transcriber;
  defaults: CloudModelDefaults;
  cloud?: typeof cloudTranscribe;
  warn?: (message: string) => void;
}

// One dictation request after validation and decoding.
export interface DictationRequest {
  samples: Float32Array;
  wav: Uint8Array;
  language?: TranscriptionLanguage;
  provider?: SttProvider;
  encryptedKey?: string;
  model?: string;
}

// Transcription text with the language (when known) and the engine used.
export interface DictationResult {
  text: string;
  language?: TranscriptionLanguage;
  engine: SttEngine;
}

// Raised when neither the provider nor the local engine can transcribe.
export class DictationUnavailableError extends Error {}

/**
 * Describes an error for logs by class name only, because provider messages may
 * echo request details.
 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

/**
 * Transcribes audio with the user's provider when one was sent, and falls back
 * to the local Whisper engine when the provider fails, the key cannot be
 * decrypted, or no provider was requested.
 */
export async function dictate(
  deps: DictationDeps,
  request: DictationRequest,
): Promise<DictationResult> {
  const cloud = deps.cloud ?? cloudTranscribe;
  const warn = deps.warn ?? console.warn;

  if (request.provider !== undefined && request.encryptedKey !== undefined) {
    try {
      const apiKey = decryptApiKey(deps.privateKey, request.encryptedKey);
      const text = await cloud({
        provider: request.provider,
        apiKey,
        model: request.model,
        language: request.language,
        wav: request.wav,
        defaults: deps.defaults,
      });
      if (text !== null) {
        return { text, language: request.language, engine: request.provider };
      }
    } catch (error) {
      warn(
        `Dictation with ${request.provider} failed (${describeError(error)}); falling back to local`,
      );
    }
  }

  if (deps.local === undefined) {
    throw new DictationUnavailableError('Transcription is not available');
  }
  const result = await deps.local.transcribe(request.samples, request.language);
  return { ...result, engine: 'local' };
}
