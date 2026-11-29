import { describe, expect, it, vi } from 'vitest';

import { verifyAnthropicKey } from './anthropic';

const TEST_API_KEY = 'sk-ant-test-secret-key';

describe('verifyAnthropicKey', () => {
  it('calls GET /v1/models with required Anthropic headers and normalizes models', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            { id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet 4' },
            { id: 'claude-3-5-haiku-20241022' },
            { id: 'claude-sonnet-4-20250514', display_name: 'Duplicate' },
            { id: '', display_name: 'Invalid empty' },
            'not-an-object',
          ],
        }),
        { status: 200 },
      ),
    );

    const result = await verifyAnthropicKey(TEST_API_KEY, { fetchFn, timeoutMs: 5_000 });

    expect(result).toEqual({
      ok: true,
      models: [
        { id: 'claude-3-5-haiku-20241022', name: 'claude-3-5-haiku-20241022' },
        { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4' },
      ],
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://api.anthropic.com/v1/models');
    expect(init?.method).toBe('GET');
    expect(init?.headers).toEqual({
      'x-api-key': TEST_API_KEY,
      'anthropic-version': '2023-06-01',
      accept: 'application/json',
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('returns INVALID_KEY on 401 and 403 responses without leaking the key', async () => {
    for (const status of [401, 403]) {
      const fetchFn = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(JSON.stringify({ error: { message: TEST_API_KEY } }), { status }),
        );

      const result = await verifyAnthropicKey(TEST_API_KEY, { fetchFn });

      expect(result).toEqual({
        ok: false,
        code: 'INVALID_KEY',
        message: 'Anthropic API key is invalid',
      });
      expect(JSON.stringify(result)).not.toContain(TEST_API_KEY);
    }
  });

  it('returns PROVIDER_UNAVAILABLE on other non-2xx statuses', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('upstream error', { status: 503 }));

    const result = await verifyAnthropicKey(TEST_API_KEY, { fetchFn });

    expect(result).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Anthropic API is unavailable',
    });
  });

  it('returns PROVIDER_UNAVAILABLE on malformed JSON or missing data array', async () => {
    const malformedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('invalid-json', { status: 200 }));
    await expect(verifyAnthropicKey(TEST_API_KEY, { fetchFn: malformedFetch })).resolves.toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Anthropic returned an unexpected response',
    });

    const missingDataFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ models: [] }), { status: 200 }));
    await expect(verifyAnthropicKey(TEST_API_KEY, { fetchFn: missingDataFetch })).resolves.toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Anthropic returned an unexpected response',
    });
  });

  it('returns PROVIDER_UNAVAILABLE on network or timeout errors without leaking the key', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error(`timeout for ${TEST_API_KEY}`));

    const result = await verifyAnthropicKey(TEST_API_KEY, { fetchFn });

    expect(result).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach Anthropic API',
    });
    expect(JSON.stringify(result)).not.toContain(TEST_API_KEY);
  });
});
