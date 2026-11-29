import { z } from 'zod';

// Default TCP port used when PORT is not configured.
export const DEFAULT_GATEWAY_PORT = 4100;

// Minimum length required for AGENT_GATEWAY_TOKEN after trimming.
export const MIN_GATEWAY_TOKEN_LENGTH = 16;

// Maximum valid TCP port number.
const MAX_PORT = 65535;

// Matches an unsigned base-10 integer string.
const DIGITS_ONLY_PATTERN = /^\d+$/;

// Validated runtime environment configuration for the gateway.
export interface GatewayEnv {
  port: number;
  gatewayToken: string;
  privateKeyPem: string;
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
  });

  if (!result.success) {
    const details = result.error.issues.map((issue) => issue.message).join('; ');
    throw new Error(`Invalid gateway environment configuration: ${details}`);
  }

  return {
    port: result.data.PORT,
    gatewayToken: result.data.AGENT_GATEWAY_TOKEN,
    privateKeyPem: result.data.AGENT_KEYS_PRIVATE_KEY,
  };
}
