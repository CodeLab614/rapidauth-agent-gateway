import { z } from 'zod';

import { MAX_ENCRYPTED_KEY_LENGTH } from '../contract';
import { STT_SAMPLE_RATE } from './pcm';

// Providers whose own models can transcribe audio (Anthropic has no audio input).
export const STT_PROVIDERS = ['openai', 'google', 'openrouter'] as const;

// Engines that can produce a transcription.
export const STT_ENGINES = ['openai', 'google', 'openrouter', 'local'] as const;

// Maximum character length of the optional provider model ID.
const MAX_MODEL_LENGTH = 200;

// Zod schema for POST /v1/audio/transcriptions request payloads.
export const transcriptionRequestSchema = z
  .strictObject({
    audio: z.string().min(1, 'audio must not be empty'),
    sampleRate: z.literal(STT_SAMPLE_RATE),
    language: z.enum(['en', 'es']).optional(),
    provider: z.enum(STT_PROVIDERS).optional(),
    encryptedKey: z.string().min(1).max(MAX_ENCRYPTED_KEY_LENGTH).optional(),
    model: z.string().trim().min(1).max(MAX_MODEL_LENGTH).optional(),
  })
  .refine((value) => (value.provider === undefined) === (value.encryptedKey === undefined), {
    message: 'provider and encryptedKey must be sent together',
  });

// Validated POST /v1/audio/transcriptions request body.
export type TranscriptionRequest = z.infer<typeof transcriptionRequestSchema>;

// Zod schema for a successful POST /v1/audio/transcriptions response.
export const transcriptionSuccessSchema = z.object({
  ok: z.literal(true),
  text: z.string(),
  language: z.enum(['en', 'es']).optional(),
  engine: z.enum(STT_ENGINES),
});

// Successful POST /v1/audio/transcriptions response payload.
export type TranscriptionSuccessResponse = z.infer<typeof transcriptionSuccessSchema>;
