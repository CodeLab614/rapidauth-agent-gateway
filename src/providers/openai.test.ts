import { describe, expect, it, vi } from 'vitest';

import { verifyOpenAiKey } from './openai';

const TEST_API_KEY = 'sk-proj-test-secret-key';

describe('verifyOpenAiKey', () => {
  it('calls GET /v1/models with Bearer authorization and normalizes models', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-4.1' }, { id: 'gpt-4.1' }, { id: '' }, null],
        }),
        { status: 200 },
      ),
    );

    const result = await verifyOpenAiKey(TEST_API_KEY, { fetchFn, timeoutMs: 4_000 });

    expect(result).toEqual({
      ok: true,
      models: [
        { id: 'gpt-4.1', name: 'gpt-4.1' },
        { id: 'gpt-4o-mini', name: 'gpt-4o-mini' },
      ],
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://api.openai.com/v1/models');
    expect(init?.method).toBe('GET');
    expect(init?.headers).toEqual({
      Authorization: `Bearer ${TEST_API_KEY}`,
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

      const result = await verifyOpenAiKey(TEST_API_KEY, { fetchFn });

      expect(result).toEqual({
        ok: false,
        code: 'INVALID_KEY',
        message: 'OpenAI API key is invalid',
      });
      expect(JSON.stringify(result)).not.toContain(TEST_API_KEY);
    }
  });

  it('returns PROVIDER_UNAVAILABLE on other non-2xx statuses', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('rate limited', { status: 429 }));

    const result = await verifyOpenAiKey(TEST_API_KEY, { fetchFn });

    expect(result).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'OpenAI API is unavailable',
    });
  });

  it('returns PROVIDER_UNAVAILABLE on malformed JSON or unexpected payload shape', async () => {
    const malformedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('{bad json', { status: 200 }));
    await expect(verifyOpenAiKey(TEST_API_KEY, { fetchFn: malformedFetch })).resolves.toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'OpenAI returned an unexpected response',
    });

    const wrongShapeFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ data: 'not-array' }), { status: 200 }));
    await expect(verifyOpenAiKey(TEST_API_KEY, { fetchFn: wrongShapeFetch })).resolves.toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'OpenAI returned an unexpected response',
    });
  });

  it('returns PROVIDER_UNAVAILABLE on network or timeout errors without leaking the key', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error(`failed with ${TEST_API_KEY}`));

    const result = await verifyOpenAiKey(TEST_API_KEY, { fetchFn });

    expect(result).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach OpenAI API',
    });
    expect(JSON.stringify(result)).not.toContain(TEST_API_KEY);
  });
});
