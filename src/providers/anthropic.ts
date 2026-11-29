import { fetchProviderResponse, isRecord, normalizeProviderModels, readJsonBody } from './helpers';
import type { ProviderFetchOptions, ProviderVerificationResult } from './types';

// Anthropic models listing endpoint used to validate API keys.
const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models';

// Required Anthropic API version header.
const ANTHROPIC_API_VERSION = '2023-06-01';

/**
 * Verifies an Anthropic API key by calling GET /v1/models and returns the
 * normalized list of available models.
 */
export async function verifyAnthropicKey(
  apiKey: string,
  options?: ProviderFetchOptions,
): Promise<ProviderVerificationResult> {
  const response = await fetchProviderResponse(
    ANTHROPIC_MODELS_URL,
    {
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_API_VERSION,
      accept: 'application/json',
    },
    options,
  );

  if (response === null) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach Anthropic API',
    };
  }

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      code: 'INVALID_KEY',
      message: 'Anthropic API key is invalid',
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Anthropic API is unavailable',
    };
  }

  const parsed = await readJsonBody(response);
  if (!parsed.ok || !isRecord(parsed.data) || !Array.isArray(parsed.data.data)) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Anthropic returned an unexpected response',
    };
  }

  const candidates = parsed.data.data.filter(isRecord).map((entry) => ({
    id: entry.id,
    name: entry.display_name,
  }));

  return {
    ok: true,
    models: normalizeProviderModels(candidates),
  };
}
