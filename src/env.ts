import { z } from 'zod';

// Default TCP port used when PORT is not configured.
export const DEFAULT_GATEWAY_PORT = 4100;

// Minimum length required for AGENT_GATEWAY_TOKEN after trimming.
export const MIN_GATEWAY_TOKEN_LENGTH = 16;

// Default Whisper model used for local speech-to-text.
export const DEFAULT_STT_MODEL = 'onnx-community/whisper-small';

// Default local speech-to-text engine.
export const DEFAULT_STT_ENGINE = 'parakeet';

// Default maximum number of concurrent live dictation sessions.
export const DEFAULT_STT_MAX_SESSIONS = 4;

// Default OpenAI transcription model used with the user's OpenAI key.
export const DEFAULT_STT_OPENAI_MODEL = 'gpt-4o-mini-transcribe';

// Default Gemini model used for transcription with the user's Google key.
export const DEFAULT_STT_GOOGLE_MODEL = 'gemini-2.5-flash';

// Default directory where downloaded speech-to-text models are cached.
export const DEFAULT_STT_CACHE_DIR = '.cache/stt-models';

// Maximum valid TCP port number.
const MAX_PORT = 65535;

// Maximum allowed number of concurrent live dictation sessions.
const MAX_STT_SESSIONS = 32;

// Matches an unsigned base-10 integer string.
const DIGITS_ONLY_PATTERN = /^\d+$/;

// Validated runtime environment configuration for the gateway.
export interface GatewayEnv {
  port: number;
  gatewayToken: string;
  privateKeyPem: string;
  sttEnabled: boolean;
  sttModel: string;
  sttEngine: 'parakeet' | 'whisper';
  sttMaxSessions: number;
  sttCacheDir: string;
  sttWarmup: boolean;
  sttOpenaiModel: string;
  sttGoogleModel: string;
  langfuseBaseUrl?: string;
  langfusePublicKey?: string;
  langfuseSecretKey?: string;
  langfuseEnvironment?: string;
  telemetryRecordContent: boolean;
}

/**
 * Normalizes a PEM string loaded from an environment variable by converting
 * escaped newline sequences into actual line breaks and trimming surrounding whitespace.
 */
export function normalizePem(value: string): string {
  return value
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .trim();
}

const portSchema = z
  .string()
  .optional()
  .transform((raw) => (raw === undefined ? '' : raw.trim()))
  .superRefine((trimmed, ctx) => {
    if (trimmed === '') {
      return;
    }

    if (!DIGITS_ONLY_PATTERN.test(trimmed)) {
      ctx.addIssue({
        code: 'custom',
        message: 'PORT must be an integer between 1 and 65535',
      });
      return;
    }

    const parsed = Number.parseInt(trimmed, 10);
    if (parsed < 1 || parsed > MAX_PORT) {
      ctx.addIssue({
        code: 'custom',
        message: 'PORT must be an integer between 1 and 65535',
      });
    }
  })
  .transform((trimmed) => (trimmed === '' ? DEFAULT_GATEWAY_PORT : Number.parseInt(trimmed, 10)));

// Parses AGENT_STT_MAX_SESSIONS as a validated integer bounded from 1 to 32.
const sttMaxSessionsSchema = z
  .string()
  .optional()
  .transform((raw) => raw?.trim() ?? '')
  .superRefine((value, ctx) => {
    if (value === '') return;
    if (!DIGITS_ONLY_PATTERN.test(value)) {
      ctx.addIssue({
        code: 'custom',
        message: 'AGENT_STT_MAX_SESSIONS must be an integer between 1 and 32',
      });
      return;
    }
    const parsed = Number.parseInt(value, 10);
    if (parsed < 1 || parsed > MAX_STT_SESSIONS) {
      ctx.addIssue({
        code: 'custom',
        message: 'AGENT_STT_MAX_SESSIONS must be an integer between 1 and 32',
      });
    }
  })
  .transform((value) => (value === '' ? DEFAULT_STT_MAX_SESSIONS : Number.parseInt(value, 10)));

/**
 * Builds a schema for an optional boolean flag that accepts `true` or `false`
 * (case-insensitive, trimmed) and falls back to a default when unset or blank.
 */
function booleanFlagSchema(name: string, defaultValue: boolean) {
  return z
    .string()
    .optional()
    .transform((raw) => (raw === undefined ? '' : raw.trim().toLowerCase()))
    .superRefine((value, ctx) => {
      if (value !== '' && value !== 'true' && value !== 'false') {
        ctx.addIssue({ code: 'custom', message: `${name} must be "true" or "false"` });
      }
    })
    .transform((value) => (value === '' ? defaultValue : value === 'true'));
}

/**
 * Builds a schema for an optional string setting that is trimmed and replaced
 * by a default when unset or blank.
 */
function stringWithDefaultSchema(defaultValue: string) {
  return z
    .string()
    .optional()
    .transform((raw) => raw?.trim() || defaultValue);
}

const gatewayEnvSchema = z.object({
  PORT: portSchema,
  AGENT_GATEWAY_TOKEN: z
    .string({ error: 'AGENT_GATEWAY_TOKEN is required' })
    .transform((value) => value.trim())
    .refine((value) => value.length >= MIN_GATEWAY_TOKEN_LENGTH, {
      message: `AGENT_GATEWAY_TOKEN must be at least ${MIN_GATEWAY_TOKEN_LENGTH} characters`,
    }),
  AGENT_KEYS_PRIVATE_KEY: z
    .string({ error: 'AGENT_KEYS_PRIVATE_KEY is required' })
    .transform((value) => normalizePem(value))
    .refine((value) => value.includes('BEGIN') && value.includes('PRIVATE KEY'), {
      message: 'AGENT_KEYS_PRIVATE_KEY must be a PEM-encoded private key',
    }),
  AGENT_STT_ENABLED: booleanFlagSchema('AGENT_STT_ENABLED', true),
  AGENT_STT_MODEL: stringWithDefaultSchema(DEFAULT_STT_MODEL),
  AGENT_STT_ENGINE: z
    .enum(['parakeet', 'whisper'])
    .optional()
    .transform((value) => value ?? DEFAULT_STT_ENGINE),
  AGENT_STT_MAX_SESSIONS: sttMaxSessionsSchema,
  AGENT_STT_CACHE_DIR: stringWithDefaultSchema(DEFAULT_STT_CACHE_DIR),
  AGENT_STT_WARMUP: booleanFlagSchema('AGENT_STT_WARMUP', false),
  AGENT_STT_OPENAI_MODEL: stringWithDefaultSchema(DEFAULT_STT_OPENAI_MODEL),
  AGENT_STT_GOOGLE_MODEL: stringWithDefaultSchema(DEFAULT_STT_GOOGLE_MODEL),
  LANGFUSE_BASE_URL: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined)
    .pipe(z.url({ error: 'LANGFUSE_BASE_URL must be a valid URL' }).optional()),
  LANGFUSE_PUBLIC_KEY: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined),
  LANGFUSE_SECRET_KEY: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined),
  LANGFUSE_ENVIRONMENT: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined),
  AGENT_TELEMETRY_RECORD_CONTENT: booleanFlagSchema('AGENT_TELEMETRY_RECORD_CONTENT', false),
});

/**
 * Parses and validates the gateway environment variables without exposing secret
 * values in validation errors.
 */
export function parseGatewayEnv(env: Record<string, string | undefined>): GatewayEnv {
  const result = gatewayEnvSchema.safeParse({
    PORT: env.PORT,
    AGENT_GATEWAY_TOKEN: env.AGENT_GATEWAY_TOKEN,
    AGENT_KEYS_PRIVATE_KEY: env.AGENT_KEYS_PRIVATE_KEY,
    AGENT_STT_ENABLED: env.AGENT_STT_ENABLED,
    AGENT_STT_MODEL: env.AGENT_STT_MODEL,
    AGENT_STT_ENGINE: env.AGENT_STT_ENGINE,
    AGENT_STT_MAX_SESSIONS: env.AGENT_STT_MAX_SESSIONS,
    AGENT_STT_CACHE_DIR: env.AGENT_STT_CACHE_DIR,
    AGENT_STT_WARMUP: env.AGENT_STT_WARMUP,
    AGENT_STT_OPENAI_MODEL: env.AGENT_STT_OPENAI_MODEL,
    AGENT_STT_GOOGLE_MODEL: env.AGENT_STT_GOOGLE_MODEL,
    LANGFUSE_BASE_URL: env.LANGFUSE_BASE_URL,
    LANGFUSE_PUBLIC_KEY: env.LANGFUSE_PUBLIC_KEY,
    LANGFUSE_SECRET_KEY: env.LANGFUSE_SECRET_KEY,
    LANGFUSE_ENVIRONMENT: env.LANGFUSE_ENVIRONMENT,
    AGENT_TELEMETRY_RECORD_CONTENT: env.AGENT_TELEMETRY_RECORD_CONTENT,
  });

  if (!result.success) {
    const details = result.error.issues.map((issue) => issue.message).join('; ');
    throw new Error(`Invalid gateway environment configuration: ${details}`);
  }

  return {
    port: result.data.PORT,
    gatewayToken: result.data.AGENT_GATEWAY_TOKEN,
    privateKeyPem: result.data.AGENT_KEYS_PRIVATE_KEY,
    sttEnabled: result.data.AGENT_STT_ENABLED,
    sttModel: result.data.AGENT_STT_MODEL,
    sttEngine: result.data.AGENT_STT_ENGINE,
    sttMaxSessions: result.data.AGENT_STT_MAX_SESSIONS,
    sttCacheDir: result.data.AGENT_STT_CACHE_DIR,
    sttWarmup: result.data.AGENT_STT_WARMUP,
    sttOpenaiModel: result.data.AGENT_STT_OPENAI_MODEL,
    sttGoogleModel: result.data.AGENT_STT_GOOGLE_MODEL,
    langfuseBaseUrl: result.data.LANGFUSE_BASE_URL,
    langfusePublicKey: result.data.LANGFUSE_PUBLIC_KEY,
    langfuseSecretKey: result.data.LANGFUSE_SECRET_KEY,
    langfuseEnvironment: result.data.LANGFUSE_ENVIRONMENT,
    telemetryRecordContent: result.data.AGENT_TELEMETRY_RECORD_CONTENT,
  };
}
