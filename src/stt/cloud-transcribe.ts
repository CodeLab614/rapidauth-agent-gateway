import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { generateText, transcribe, type LanguageModel } from 'ai';

import type { STT_PROVIDERS } from './contract';
import type { TranscriptionLanguage } from './transcriber';

// Provider that can transcribe audio with the user's own key.
export type SttProvider = (typeof STT_PROVIDERS)[number];

// Provider model IDs used when the request does not name a usable one.
export interface CloudModelDefaults {
  openaiModel: string;
  googleModel: string;
}

// Parameters for one provider-backed transcription.
export interface CloudTranscribeParams {
  provider: SttProvider;
  apiKey: string;
  model?: string;
  language?: TranscriptionLanguage;
  wav: Uint8Array;
  defaults: CloudModelDefaults;
}

// Maximum time in milliseconds a provider may take before the local engine is used.
export const CLOUD_TIMEOUT_MS = 60_000;

/**
 * Builds the instruction sent with the audio to multimodal language models,
 * asking for a verbatim transcript in the spoken language.
 */
function buildInstruction(language?: TranscriptionLanguage): string {
  const hint = language === undefined ? '' : ` The speaker's language is ${language}.`;
  return `Transcribe this audio verbatim in the language that is spoken.${hint} Do not translate and do not add commentary. Return only the transcription text.`;
}

/**
 * Asks a multimodal language model to transcribe a WAV file and returns its text.
 */
async function transcribeWithLanguageModel(
  model: LanguageModel,
  params: CloudTranscribeParams,
): Promise<string> {
  const result = await generateText({
    model,
    abortSignal: AbortSignal.timeout(CLOUD_TIMEOUT_MS),
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: buildInstruction(params.language) },
          { type: 'file', mediaType: 'audio/wav', data: params.wav },
        ],
      },
    ],
  });
  return result.text;
}

/**
 * Transcribes audio with the user's provider. Returns `null` when the provider
 * cannot be used for this request (OpenRouter without a model) so the caller
 * falls back to the local engine; any provider failure is thrown.
 */
export async function cloudTranscribe(params: CloudTranscribeParams): Promise<string | null> {
  const { provider, apiKey } = params;

  if (provider === 'openai') {
    const result = await transcribe({
      model: createOpenAI({ apiKey }).transcription(params.defaults.openaiModel),
      audio: params.wav,
      abortSignal: AbortSignal.timeout(CLOUD_TIMEOUT_MS),
      ...(params.language === undefined
        ? {}
        : { providerOptions: { openai: { language: params.language } } }),
    });
    return result.text;
  }

  if (provider === 'google') {
    const modelId =
      params.model?.startsWith('gemini') === true ? params.model : params.defaults.googleModel;
    return transcribeWithLanguageModel(createGoogleGenerativeAI({ apiKey })(modelId), params);
  }

  if (params.model === undefined) {
    return null;
  }
  return transcribeWithLanguageModel(createOpenRouter({ apiKey }).chat(params.model), params);
}
