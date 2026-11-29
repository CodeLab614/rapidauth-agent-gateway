import { describe, expect, it, vi } from 'vitest';

import { verifyProviderKey } from './verify-key';

describe('verifyProviderKey', () => {
  it('dispatches anthropic verification to the Anthropic models endpoint', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet 4' }],
        }),
        { status: 200 },
      ),
    );

    const result = await verifyProviderKey('anthropic', 'sk-ant-test', { fetchFn });

    expect(result).toEqual({
      ok: true,
      models: [{ id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4' }],
    });
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://api.anthropic.com/v1/models');
  });

  it('dispatches openai verification to the OpenAI models endpoint', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ data: [{ id: 'gpt-4.1' }] }), { status: 200 }),
      );

    const result = await verifyProviderKey('openai', 'sk-openai-test', { fetchFn });

    expect(result).toEqual({
      ok: true,
      models: [{ id: 'gpt-4.1', name: 'gpt-4.1' }],
    });
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://api.openai.com/v1/models');
  });

  it('dispatches google verification to the Google Gemini models endpoint using header auth', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-2.5-pro',
              displayName: 'Gemini 2.5 Pro',
              supportedGenerationMethods: ['generateContent'],
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const result = await verifyProviderKey('google', 'google-secret-key', { fetchFn });

    expect(result).toEqual({
      ok: true,
      models: [{ id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }],
    });
    expect(fetchFn.mock.calls[0]?.[0]).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models',
    );
  });

  it('dispatches openrouter verification to /api/v1/key then /api/v1/models', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: {} }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: 'openai/gpt-4o', name: 'OpenAI: GPT-4o' }] }), {
          status: 200,
        }),
      );

    const result = await verifyProviderKey('openrouter', 'sk-or-test', { fetchFn });

    expect(result).toEqual({
      ok: true,
      models: [{ id: 'openai/gpt-4o', name: 'OpenAI: GPT-4o' }],
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://openrouter.ai/api/v1/key');
    expect(fetchFn.mock.calls[1]?.[0]).toBe('https://openrouter.ai/api/v1/models');
  });
});
