import type { ProviderModel } from '../contract';

// Default timeout in milliseconds applied to outbound provider HTTP requests.
export const DEFAULT_PROVIDER_TIMEOUT_MS = 10_000;

// Discriminated union returned by provider API key verification calls.
export type ProviderVerificationResult =
  | {
      ok: true;
      models: ProviderModel[];
    }
  | {
      ok: false;
      code: 'INVALID_KEY' | 'PROVIDER_UNAVAILABLE';
      message: string;
    };

// Optional HTTP transport overrides for outbound provider verification requests.
export interface ProviderFetchOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}
