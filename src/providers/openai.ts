import { fetchProviderResponse, isRecord, normalizeProviderModels, readJsonBody } from './helpers';
import type { ProviderFetchOptions, ProviderVerificationResult } from './types';

// OpenAI models listing endpoint used to validate API keys.
const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models';

/**
 * Verifies an OpenAI API key by calling GET /v1/models and returns the
 * normalized list of available models.
 */
export async function verifyOpenAiKey(
  apiKey: string,
  options?: ProviderFetchOptions,
): Promise<ProviderVerificationResult> {
  const response = await fetchProviderResponse(
    OPENAI_MODELS_URL,
    {
      Authorization: `Bearer ${apiKey}`,
      accept: 'application/json',
    },
    options,
  );

  if (response === null) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach OpenAI API',
    };
  }

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      code: 'INVALID_KEY',
      message: 'OpenAI API key is invalid',
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'OpenAI API is unavailable',
    };
  }

  const parsed = await readJsonBody(response);
  if (!parsed.ok || !isRecord(parsed.data) || !Array.isArray(parsed.data.data)) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'OpenAI returned an unexpected response',
    };
  }

  const candidates = parsed.data.data.filter(isRecord).map((entry) => ({
    id: entry.id,
    name: entry.id,
  }));

  return {
    ok: true,
    models: normalizeProviderModels(candidates),
  };
}
