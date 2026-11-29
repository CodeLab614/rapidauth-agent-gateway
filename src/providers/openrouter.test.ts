import { describe, expect, it, vi } from 'vitest';

import { verifyOpenRouterKey } from './openrouter';

const TEST_API_KEY = 'sk-or-v1-test-secret-key';

describe('verifyOpenRouterKey', () => {
  it('verifies the key via /api/v1/key before calling /api/v1/models and normalizes models', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { label: 'dev' } }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              { id: 'openai/gpt-4o', name: 'OpenAI: GPT-4o' },
              { id: 'anthropic/claude-3.7-sonnet' },
              { id: 'openai/gpt-4o', name: 'Duplicate' },
              { id: '' },
              42,
            ],
          }),
          { status: 200 },
        ),
      );

    const result = await verifyOpenRouterKey(TEST_API_KEY, { fetchFn, timeoutMs: 4_000 });

    expect(result).toEqual({
      ok: true,
      models: [
        { id: 'anthropic/claude-3.7-sonnet', name: 'anthropic/claude-3.7-sonnet' },
        { id: 'openai/gpt-4o', name: 'OpenAI: GPT-4o' },
      ],
    });

    expect(fetchFn).toHaveBeenCalledTimes(2);
    const [firstUrl, firstInit] = fetchFn.mock.calls[0]!;
    const [secondUrl, secondInit] = fetchFn.mock.calls[1]!;

    expect(firstUrl).toBe('https://openrouter.ai/api/v1/key');
    expect(secondUrl).toBe('https://openrouter.ai/api/v1/models');
    expect(firstInit?.headers).toEqual({
      Authorization: `Bearer ${TEST_API_KEY}`,
      accept: 'application/json',
    });
    expect(secondInit?.headers).toEqual({
      Authorization: `Bearer ${TEST_API_KEY}`,
      accept: 'application/json',
    });
    expect(firstInit?.signal).toBeInstanceOf(AbortSignal);
    expect(secondInit?.signal).toBeInstanceOf(AbortSignal);
    expect(firstInit?.signal).not.toBe(secondInit?.signal);
  });

  it('stops after /api/v1/key returns 401 or 403 and does not call /api/v1/models', async () => {
    for (const status of [401, 403]) {
      const fetchFn = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(JSON.stringify({ error: { message: TEST_API_KEY } }), { status }),
        );

      const result = await verifyOpenRouterKey(TEST_API_KEY, { fetchFn });

      expect(result).toEqual({
        ok: false,
        code: 'INVALID_KEY',
        message: 'OpenRouter API key is invalid',
      });
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(result)).not.toContain(TEST_API_KEY);
    }
  });

  it('stops after /api/v1/key returns a non-200 status and returns PROVIDER_UNAVAILABLE', async () => {
    for (const status of [204, 500, 503]) {
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status }));

      const result = await verifyOpenRouterKey(TEST_API_KEY, { fetchFn });

      expect(result).toEqual({
        ok: false,
        code: 'PROVIDER_UNAVAILABLE',
        message: 'OpenRouter API is unavailable',
      });
      expect(fetchFn).toHaveBeenCalledTimes(1);
    }
  });

  it('returns PROVIDER_UNAVAILABLE if /api/v1/key fails with a network or timeout error', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error(`network failure ${TEST_API_KEY}`));

    const result = await verifyOpenRouterKey(TEST_API_KEY, { fetchFn });

    expect(result).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach OpenRouter API',
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain(TEST_API_KEY);
  });

  it('handles errors returned by /api/v1/models after /api/v1/key succeeds', async () => {
    const unauthorizedModelsFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockResolvedValueOnce(new Response('denied', { status: 401 }));
    await expect(
      verifyOpenRouterKey(TEST_API_KEY, { fetchFn: unauthorizedModelsFetch }),
    ).resolves.toEqual({
      ok: false,
      code: 'INVALID_KEY',
      message: 'OpenRouter API key is invalid',
    });

    const forbiddenModelsFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
    await expect(
      verifyOpenRouterKey(TEST_API_KEY, { fetchFn: forbiddenModelsFetch }),
    ).resolves.toEqual({
      ok: false,
      code: 'INVALID_KEY',
      message: 'OpenRouter API key is invalid',
    });

    const serverErrorModelsFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
    await expect(
      verifyOpenRouterKey(TEST_API_KEY, { fetchFn: serverErrorModelsFetch }),
    ).resolves.toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'OpenRouter API is unavailable',
    });

    const networkErrorModelsFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockRejectedValueOnce(new Error(`timeout ${TEST_API_KEY}`));
    const networkResult = await verifyOpenRouterKey(TEST_API_KEY, {
      fetchFn: networkErrorModelsFetch,
    });
    expect(networkResult).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach OpenRouter API',
    });
    expect(JSON.stringify(networkResult)).not.toContain(TEST_API_KEY);
  });

  it('returns PROVIDER_UNAVAILABLE on malformed JSON or missing data array from /api/v1/models', async () => {
    const malformedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockResolvedValueOnce(new Response('not-json', { status: 200 }));
    await expect(verifyOpenRouterKey(TEST_API_KEY, { fetchFn: malformedFetch })).resolves.toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'OpenRouter returned an unexpected response',
    });

    const missingDataFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ models: [] }), { status: 200 }));
    await expect(verifyOpenRouterKey(TEST_API_KEY, { fetchFn: missingDataFetch })).resolves.toEqual(
      {
        ok: false,
        code: 'PROVIDER_UNAVAILABLE',
        message: 'OpenRouter returned an unexpected response',
      },
    );
  });
});
