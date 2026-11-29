import { fetchProviderResponse, isRecord, normalizeProviderModels, readJsonBody } from './helpers';
import type { ProviderFetchOptions, ProviderVerificationResult } from './types';

// OpenRouter authenticated key verification endpoint.
const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';

// OpenRouter public models listing endpoint (called only after /api/v1/key succeeds).
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

/**
 * Verifies an OpenRouter API key against GET /api/v1/key first (because
 * /api/v1/models is public and does not authenticate keys), then fetches
 * and normalizes the available models list.
 */
export async function verifyOpenRouterKey(
  apiKey: string,
  options?: ProviderFetchOptions,
): Promise<ProviderVerificationResult> {
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    accept: 'application/json',
  };

  const keyResponse = await fetchProviderResponse(OPENROUTER_KEY_URL, headers, options);
  if (keyResponse === null) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach OpenRouter API',
    };
  }

  if (keyResponse.status === 401 || keyResponse.status === 403) {
    return {
      ok: false,
      code: 'INVALID_KEY',
      message: 'OpenRouter API key is invalid',
    };
  }

  if (keyResponse.status !== 200) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'OpenRouter API is unavailable',
    };
  }

  const modelsResponse = await fetchProviderResponse(OPENROUTER_MODELS_URL, headers, options);
  if (modelsResponse === null) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach OpenRouter API',
    };
  }

  if (modelsResponse.status === 401 || modelsResponse.status === 403) {
    return {
      ok: false,
      code: 'INVALID_KEY',
      message: 'OpenRouter API key is invalid',
    };
  }

  if (!modelsResponse.ok) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'OpenRouter API is unavailable',
    };
  }

  const parsed = await readJsonBody(modelsResponse);
  if (!parsed.ok || !isRecord(parsed.data) || !Array.isArray(parsed.data.data)) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'OpenRouter returned an unexpected response',
    };
  }

  const candidates = parsed.data.data.filter(isRecord).map((entry) => ({
    id: entry.id,
    name: entry.name,
  }));

  return {
    ok: true,
    models: normalizeProviderModels(candidates),
  };
}
