import type { ProviderModel } from '../contract';
import { DEFAULT_PROVIDER_TIMEOUT_MS, type ProviderFetchOptions } from './types';

// Unvalidated model descriptor extracted from an upstream provider response.
export interface RawModelCandidate {
  id: unknown;
  name?: unknown;
}

// Result of safely parsing a JSON response body from a provider.
export type JsonBodyResult = { ok: true; data: unknown } | { ok: false };

/**
 * Type guard that checks whether an unknown value is a non-null plain object record.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Filters invalid model entries, normalizes missing display names, deduplicates
 * by model ID, and sorts results deterministically in ASCII order by ID.
 */
export function normalizeProviderModels(candidates: readonly RawModelCandidate[]): ProviderModel[] {
  const byId = new Map<string, ProviderModel>();

  for (const candidate of candidates) {
    if (typeof candidate.id !== 'string') {
      continue;
    }

    const id = candidate.id.trim();
    if (id.length === 0 || byId.has(id)) {
      continue;
    }

    const rawName = typeof candidate.name === 'string' ? candidate.name.trim() : '';
    const name = rawName.length > 0 ? rawName : id;

    byId.set(id, { id, name });
  }

  return Array.from(byId.values()).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * Executes a GET request against an upstream provider with an AbortSignal timeout,
 * returning null on any network, abort, or timeout failure without leaking secrets.
 */
export async function fetchProviderResponse(
  url: string,
  headers: Record<string, string>,
  options?: ProviderFetchOptions,
): Promise<Response | null> {
  const fetchFn = options?.fetchFn ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;

  try {
    return await fetchFn(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return null;
  }
}

/**
 * Safely parses a JSON response body without throwing on malformed payloads.
 */
export async function readJsonBody(response: Response): Promise<JsonBodyResult> {
  try {
    const data: unknown = await response.json();
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}
