import { describe, expect, it, vi } from 'vitest';

import { fetchProviderResponse, isRecord, normalizeProviderModels, readJsonBody } from './helpers';
import { DEFAULT_PROVIDER_TIMEOUT_MS } from './types';

describe('isRecord', () => {
  it('returns true only for non-null non-array objects', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ id: 'a' })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord(undefined)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord('text')).toBe(false);
    expect(isRecord(42)).toBe(false);
  });
});

describe('normalizeProviderModels', () => {
  it('filters invalid entries, falls back to id for missing names, deduplicates, and sorts by id', () => {
    const result = normalizeProviderModels([
      { id: 'z-model', name: 'Z Model' },
      { id: 123, name: 'Non-string ID' },
      { id: '', name: 'Empty ID' },
      { id: '   ', name: 'Whitespace ID' },
      { id: 'a-model', name: '  ' },
      { id: 'm-model' },
      { id: 'a-model', name: 'Duplicate should be ignored' },
      { id: ' b-model ', name: ' B Model ' },
    ]);

    expect(result).toEqual([
      { id: 'a-model', name: 'a-model' },
      { id: 'b-model', name: 'B Model' },
      { id: 'm-model', name: 'm-model' },
      { id: 'z-model', name: 'Z Model' },
    ]);
  });

  it('returns an empty array when no valid entries are provided', () => {
    expect(normalizeProviderModels([])).toEqual([]);
    expect(normalizeProviderModels([{ id: null }, { id: '' }])).toEqual([]);
  });
});

describe('fetchProviderResponse', () => {
  it('performs a GET request with headers and an AbortSignal timeout', async () => {
    const mockResponse = new Response(JSON.stringify({ ok: true }), { status: 200 });
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(mockResponse);

    const response = await fetchProviderResponse(
      'https://example.test/models',
      { accept: 'application/json' },
      { fetchFn, timeoutMs: 2_500 },
    );

    expect(response).toBe(mockResponse);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const [calledUrl, init] = fetchFn.mock.calls[0]!;
    expect(calledUrl).toBe('https://example.test/models');
    expect(init?.method).toBe('GET');
    expect(init?.headers).toEqual({ accept: 'application/json' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('uses global fetch and DEFAULT_PROVIDER_TIMEOUT_MS when options are omitted', async () => {
    const mockResponse = new Response('{}', { status: 200 });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(mockResponse);
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');

    try {
      const response = await fetchProviderResponse('https://example.test/default', {
        accept: 'application/json',
      });

      expect(response).toBe(mockResponse);
      expect(timeoutSpy).toHaveBeenCalledWith(DEFAULT_PROVIDER_TIMEOUT_MS);
    } finally {
      fetchSpy.mockRestore();
      timeoutSpy.mockRestore();
    }
  });

  it('returns null when fetch rejects with a network or timeout error', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new Error('network failure'));

    const response = await fetchProviderResponse(
      'https://example.test/models',
      { accept: 'application/json' },
      { fetchFn },
    );

    expect(response).toBeNull();
  });
});

describe('readJsonBody', () => {
  it('returns parsed data for valid JSON responses', async () => {
    const response = new Response(JSON.stringify({ data: [1, 2] }), { status: 200 });
    await expect(readJsonBody(response)).resolves.toEqual({ ok: true, data: { data: [1, 2] } });
  });

  it('returns ok false for malformed JSON responses', async () => {
    const response = new Response('not-json{', { status: 200 });
    await expect(readJsonBody(response)).resolves.toEqual({ ok: false });
  });
});
