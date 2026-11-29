import { fetchProviderResponse, isRecord, normalizeProviderModels, readJsonBody } from './helpers';
import type { ProviderFetchOptions, ProviderVerificationResult } from './types';

// Google Gemini models listing endpoint (key sent via header, never in query string).
const GOOGLE_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

// Prefix stripped from Google Gemini resource names (e.g. "models/gemini-2.5-pro").
const GOOGLE_MODEL_PREFIX = 'models/';

// Generation method required when supportedGenerationMethods is returned.
const GENERATE_CONTENT_METHOD = 'generateContent';

/**
 * Inspects a Google 400 error payload to determine whether the rejection
 * specifically indicates an invalid API key.
 */
function isGoogleInvalidKeyPayload(payload: unknown): boolean {
  if (!isRecord(payload) || !isRecord(payload.error)) {
    return false;
  }

  const { message, details } = payload.error;
  if (typeof message === 'string') {
    const normalized = message.toLowerCase();
    if (normalized.includes('api key not valid') || normalized.includes('api_key_invalid')) {
      return true;
    }
  }

  if (Array.isArray(details)) {
    return details.some((detail) => isRecord(detail) && detail.reason === 'API_KEY_INVALID');
  }

  return false;
}

/**
 * Verifies a Google Gemini API key by calling GET /v1beta/models with the
 * `x-goog-api-key` header and returns normalized models supporting generateContent.
 */
export async function verifyGoogleKey(
  apiKey: string,
  options?: ProviderFetchOptions,
): Promise<ProviderVerificationResult> {
  const response = await fetchProviderResponse(
    GOOGLE_MODELS_URL,
    {
      'x-goog-api-key': apiKey,
      accept: 'application/json',
    },
    options,
  );

  if (response === null) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach Google API',
    };
  }

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      code: 'INVALID_KEY',
      message: 'Google API key is invalid',
    };
  }

  if (response.status === 400) {
    const parsedError = await readJsonBody(response);
    if (parsedError.ok && isGoogleInvalidKeyPayload(parsedError.data)) {
      return {
        ok: false,
        code: 'INVALID_KEY',
        message: 'Google API key is invalid',
      };
    }

    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Google API is unavailable',
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Google API is unavailable',
    };
  }

  const parsed = await readJsonBody(response);
  if (!parsed.ok || !isRecord(parsed.data) || !Array.isArray(parsed.data.models)) {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Google returned an unexpected response',
    };
  }

  const candidates = parsed.data.models
    .filter(isRecord)
    .filter((entry) => {
      if (!Array.isArray(entry.supportedGenerationMethods)) {
        return true;
      }

      return entry.supportedGenerationMethods.includes(GENERATE_CONTENT_METHOD);
    })
    .map((entry) => {
      const rawName = typeof entry.name === 'string' ? entry.name.trim() : '';
      const id = rawName.startsWith(GOOGLE_MODEL_PREFIX)
        ? rawName.slice(GOOGLE_MODEL_PREFIX.length)
        : rawName;

      return {
        id,
        name: entry.displayName,
      };
    });

  return {
    ok: true,
    models: normalizeProviderModels(candidates),
  };
}
