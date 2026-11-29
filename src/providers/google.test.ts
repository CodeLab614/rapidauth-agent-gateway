import { describe, expect, it, vi } from 'vitest';

import { verifyGoogleKey } from './google';

const TEST_API_KEY = 'AIzaSy-test-secret-google-key';

describe('verifyGoogleKey', () => {
  it('sends the API key in x-goog-api-key header (never query string), filters methods, strips models/ prefix, and sorts', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-2.5-pro',
              displayName: 'Gemini 2.5 Pro',
              supportedGenerationMethods: ['generateContent', 'countTokens'],
            },
            {
              name: 'models/text-embedding-004',
              displayName: 'Text Embedding 004',
              supportedGenerationMethods: ['embedContent'],
            },
            {
              name: 'models/gemini-2.5-flash',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'gemini-legacy',
              displayName: 'Gemini Legacy',
            },
            {
              name: 'models/',
              displayName: 'Invalid stripped empty',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 123,
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/gemini-2.5-pro',
              displayName: 'Duplicate',
              supportedGenerationMethods: ['generateContent'],
            },
            'not-an-object',
          ],
        }),
        { status: 200 },
      ),
    );

    const result = await verifyGoogleKey(TEST_API_KEY, { fetchFn, timeoutMs: 3_000 });

    expect(result).toEqual({
      ok: true,
      models: [
        { id: 'gemini-2.5-flash', name: 'gemini-2.5-flash' },
        { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
        { id: 'gemini-legacy', name: 'Gemini Legacy' },
      ],
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models');
    expect(String(url)).not.toContain('key=');
    expect(String(url)).not.toContain(TEST_API_KEY);
    expect(init?.method).toBe('GET');
    expect(init?.headers).toEqual({
      'x-goog-api-key': TEST_API_KEY,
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

      const result = await verifyGoogleKey(TEST_API_KEY, { fetchFn });

      expect(result).toEqual({
        ok: false,
        code: 'INVALID_KEY',
        message: 'Google API key is invalid',
      });
      expect(JSON.stringify(result)).not.toContain(TEST_API_KEY);
    }
  });

  it('returns INVALID_KEY on 400 when payload message or details indicates invalid API key', async () => {
    const payloads = [
      { error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } },
      { error: { code: 400, message: 'Request rejected: API_KEY_INVALID' } },
      {
        error: {
          code: 400,
          message: 'Invalid argument',
          details: [
            { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' },
          ],
        },
      },
    ];

    for (const payload of payloads) {
      const fetchFn = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(JSON.stringify(payload), { status: 400 }));

      await expect(verifyGoogleKey(TEST_API_KEY, { fetchFn })).resolves.toEqual({
        ok: false,
        code: 'INVALID_KEY',
        message: 'Google API key is invalid',
      });
    }
  });

  it('returns PROVIDER_UNAVAILABLE on 400 with unrelated or malformed payloads', async () => {
    const responses = [
      new Response(JSON.stringify({ error: { message: 'Invalid page size' } }), { status: 400 }),
      new Response(
        JSON.stringify({
          error: { message: 'Bad request', details: ['non-object', { reason: 'OTHER' }] },
        }),
        { status: 400 },
      ),
      new Response(JSON.stringify({ error: { code: 400 } }), { status: 400 }),
      new Response(JSON.stringify({ unexpected: true }), { status: 400 }),
      new Response('not-json', { status: 400 }),
    ];

    for (const response of responses) {
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(response);

      await expect(verifyGoogleKey(TEST_API_KEY, { fetchFn })).resolves.toEqual({
        ok: false,
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Google API is unavailable',
      });
    }
  });

  it('returns PROVIDER_UNAVAILABLE on other non-2xx statuses', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('server error', { status: 500 }));

    const result = await verifyGoogleKey(TEST_API_KEY, { fetchFn });

    expect(result).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Google API is unavailable',
    });
  });

  it('returns PROVIDER_UNAVAILABLE on malformed JSON or unexpected payload shape', async () => {
    const malformedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('not-json', { status: 200 }));
    await expect(verifyGoogleKey(TEST_API_KEY, { fetchFn: malformedFetch })).resolves.toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Google returned an unexpected response',
    });

    const missingModelsFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    await expect(verifyGoogleKey(TEST_API_KEY, { fetchFn: missingModelsFetch })).resolves.toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Google returned an unexpected response',
    });
  });

  it('returns PROVIDER_UNAVAILABLE on network or timeout errors without leaking the key', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error(`timeout for ${TEST_API_KEY}`));

    const result = await verifyGoogleKey(TEST_API_KEY, { fetchFn });

    expect(result).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach Google API',
    });
    expect(JSON.stringify(result)).not.toContain(TEST_API_KEY);
  });
});
