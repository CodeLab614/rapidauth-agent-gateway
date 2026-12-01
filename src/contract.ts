import { z } from 'zod';

// Current HTTP contract and gateway version.
export const GATEWAY_VERSION = '0.6.0';

// Closed list of supported LLM providers in v1.
export const AGENT_PROVIDERS = ['anthropic', 'openai', 'google', 'openrouter'] as const;

// Closed list of error codes returned by gateway endpoints.
export const GATEWAY_ERROR_CODES = [
  'INVALID_REQUEST',
  'UNAUTHORIZED',
  'DECRYPT_FAILED',
  'INVALID_KEY',
  'PROVIDER_UNAVAILABLE',
  'AUDIO_TOO_LONG',
  'TRANSCRIPTION_UNAVAILABLE',
  'DICTATION_SESSION_NOT_FOUND',
] as const;

// Maximum allowed character length for a base64-encoded encrypted API key payload.
export const MAX_ENCRYPTED_KEY_LENGTH = 4096;

// Matches standard RFC 4648 base64 payloads with valid padding and no whitespace.
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// Matches a lowercase 64-character SHA-256 hex digest.
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

// Zod schema for the closed provider enum.
export const agentProviderSchema = z.enum(AGENT_PROVIDERS);

// Supported LLM provider identifier.
export type AgentProvider = z.infer<typeof agentProviderSchema>;

// Zod schema for the closed gateway error code enum.
export const gatewayErrorCodeSchema = z.enum(GATEWAY_ERROR_CODES);

// Closed error code returned by gateway error responses.
export type GatewayErrorCode = z.infer<typeof gatewayErrorCodeSchema>;

// Zod schema for POST /v1/keys/test request payloads.
export const keyTestRequestSchema = z.object({
  provider: agentProviderSchema,
  encryptedKey: z
    .string()
    .min(1, 'encryptedKey must not be empty')
    .max(MAX_ENCRYPTED_KEY_LENGTH, `encryptedKey must not exceed ${MAX_ENCRYPTED_KEY_LENGTH} chars`)
    .regex(BASE64_PATTERN, 'encryptedKey must be a valid base64 string'),
});

// Validated POST /v1/keys/test request body.
export type KeyTestRequest = z.infer<typeof keyTestRequestSchema>;

// Zod schema for a single model returned by a provider verification call.
export const providerModelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
});

// Provider model descriptor returned by POST /v1/keys/test.
export type ProviderModel = z.infer<typeof providerModelSchema>;

// Zod schema for a successful POST /v1/keys/test response.
export const keyTestSuccessSchema = z.object({
  ok: z.literal(true),
  models: z.array(providerModelSchema),
});

// Successful POST /v1/keys/test response payload.
export type KeyTestSuccessResponse = z.infer<typeof keyTestSuccessSchema>;

// Zod schema for gateway error responses.
export const gatewayErrorSchema = z.object({
  ok: z.literal(false),
  code: gatewayErrorCodeSchema,
  message: z.string().min(1),
});

// Error response payload returned by gateway endpoints.
export type GatewayErrorResponse = z.infer<typeof gatewayErrorSchema>;

// Zod schema for GET /v1/health responses.
export const healthResponseSchema = z.object({
  ok: z.literal(true),
  version: z.string().min(1),
  keyFingerprint: z
    .string()
    .regex(
      SHA256_HEX_PATTERN,
      'keyFingerprint must be a 64-character lowercase SHA-256 hex digest',
    ),
});

// Response payload returned by GET /v1/health.
export type HealthResponse = z.infer<typeof healthResponseSchema>;
