import { describe, expect, it, vi } from 'vitest';

import { createPerformanceRouter } from './v1-performance';

describe('performance route', () => {
  it('requires Bearer authentication and rejects unknown ranges', async () => {
    const router = createPerformanceRouter({ gatewayToken: 'a-valid-test-token-123' });
    const unauthenticated = await router.request('/');
    expect(unauthenticated.status).toBe(401);
    const invalidRange = await router.request('/?range=8d', {
      headers: { authorization: 'Bearer a-valid-test-token-123' },
    });
    expect(invalidRange.status).toBe(400);
  });

  it('returns unavailable without Langfuse credentials', async () => {
    const router = createPerformanceRouter({ gatewayToken: 'a-valid-test-token-123' });
    const response = await router.request('/?range=7d', {
      headers: { authorization: 'Bearer a-valid-test-token-123' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, available: false, reason: 'not_configured' });
  });

  it('defaults the range and caches available responses per range', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    const router = createPerformanceRouter({
      gatewayToken: 'a-valid-test-token-123',
      langfuse: {
        baseUrl: 'http://langfuse',
        publicKey: 'public',
        secretKey: 'secret',
        environment: 'preview',
      },
      fetchFn,
      now: () => new Date('2026-11-30T12:00:00.000Z'),
    });
    const headers = { authorization: 'Bearer a-valid-test-token-123' };
    const first = await router.request('/', { headers });
    const second = await router.request('/', { headers });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      ok: true,
      available: true,
      range: '7d',
      allEnvironments: false,
    });
    expect(await second.json()).toMatchObject({ range: '7d' });
    expect(fetchFn).toHaveBeenCalledTimes(36);
  });

  it('treats incomplete credentials as unconfigured', async () => {
    const router = createPerformanceRouter({
      gatewayToken: 'a-valid-test-token-123',
      langfuse: { baseUrl: 'http://langfuse', publicKey: '', secretKey: 'secret' },
    });
    const response = await router.request('/', {
      headers: { authorization: 'Bearer a-valid-test-token-123' },
    });
    expect(await response.json()).toEqual({ ok: true, available: false, reason: 'not_configured' });
  });

  it('sanitizes Langfuse errors into PROVIDER_UNAVAILABLE', async () => {
    const router = createPerformanceRouter({
      gatewayToken: 'a-valid-test-token-123',
      langfuse: { baseUrl: 'http://langfuse', publicKey: 'public', secretKey: 'secret' },
      fetchFn: vi.fn<typeof fetch>().mockRejectedValue(new Error('internal secret failure')),
    });
    const response = await router.request('/?range=7d', {
      headers: { authorization: 'Bearer a-valid-test-token-123' },
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Performance data is unavailable',
    });
  });
});
