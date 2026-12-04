import { describe, expect, it, vi } from 'vitest';

import { createLangfuseQueryClient } from './langfuse-query';

describe('Langfuse query client', () => {
  it('uses Basic auth, v2 metrics, v2 observations and v3 scores', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      const data = url.includes('/scores?')
        ? [{ name: 'user-feedback', value: -1, subject: { kind: 'trace', id: 'turn-id' } }]
        : url.includes('/observations?')
          ? [{ id: 'observation-id' }, null]
          : [{ count_count: 2 }];
      return new Response(JSON.stringify({ data }), { status: 200 });
    });
    const client = createLangfuseQueryClient({
      baseUrl: 'http://localhost:3100/',
      publicKey: 'public',
      secretKey: 'secret',
      environment: 'preview',
      fetchFn,
    });

    const result = await client.read({
      from: new Date('2026-11-01T00:00:00.000Z'),
      to: new Date('2026-11-08T00:00:00.000Z'),
    });

    const urls = fetchFn.mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.includes('/api/public/v2/metrics?query='))).toBe(true);
    expect(urls.some((url) => url.includes('/api/public/v2/observations?'))).toBe(true);
    expect(urls.some((url) => url.includes('/api/public/v3/scores?'))).toBe(true);
    expect(fetchFn.mock.calls[0]?.[1]?.headers).toMatchObject({
      authorization: `Basic ${Buffer.from('public:secret').toString('base64')}`,
    });
    expect(urls.join(' ')).toContain('preview');
    expect(result.observations).toEqual([{ id: 'observation-id' }]);
    expect(result.scores[0]?.traceId).toBe('turn-id');
    const scoreMetric = fetchFn.mock.calls
      .map(([url]) => new URL(String(url)))
      .map((url) => url.searchParams.get('query'))
      .find(
        (query) =>
          query !== null &&
          JSON.parse(query).filters.some((filter: { column: string }) => filter.column === 'value'),
      );
    expect(scoreMetric).toContain('"type":"number"');
    expect(result.metrics.feedbackCount).toEqual([{ count_count: 2 }]);
    expect(result.metrics.cacheWriteTokens).toBeUndefined();
    const metricQueries = fetchFn.mock.calls
      .map(([input]) => new URL(String(input)).searchParams.get('query'))
      .filter((query): query is string => query !== null)
      .map(
        (query) => JSON.parse(query) as { metrics: Array<{ measure: string }>; filters: unknown[] },
      );
    expect(
      metricQueries.filter((query) => query.metrics[0]?.measure === 'usageByType'),
    ).toHaveLength(2);
    expect(
      metricQueries.some((query) =>
        query.filters.some((filter) => JSON.stringify(filter).includes('contains')),
      ),
    ).toBe(true);
  });

  it('paginates metadata observations with a bounded cursor walk', async () => {
    const cursors: Array<string | undefined> = [];
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/observations')) {
        const cursor = url.searchParams.get('cursor') ?? undefined;
        cursors.push(cursor);
        return new Response(
          JSON.stringify({
            data: [{ id: cursor ? 'second' : 'first' }],
            meta: cursor ? { cursor: null } : { cursor: 'next-page' },
          }),
        );
      }
      if (url.pathname.endsWith('/scores')) return new Response(JSON.stringify({ data: [] }));
      return new Response(JSON.stringify({ data: [] }));
    });
    const client = createLangfuseQueryClient({
      baseUrl: 'http://localhost:3100',
      publicKey: 'public',
      secretKey: 'secret',
      fetchFn,
    });

    const result = await client.read({
      from: new Date('2026-11-01T00:00:00.000Z'),
      to: new Date('2026-11-08T00:00:00.000Z'),
    });

    expect(cursors).toEqual([undefined, 'next-page']);
    expect(result.observations.map((item) => item.id)).toEqual(['first', 'second']);
  });

  it('handles non-object metric and observation responses as empty data', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      return new Response(url.pathname.endsWith('/scores') ? '{}' : 'null');
    });
    const client = createLangfuseQueryClient({
      baseUrl: 'http://localhost:3100',
      publicKey: 'public',
      secretKey: 'secret',
      fetchFn,
    });

    const result = await client.read({
      from: new Date('2026-11-01T00:00:00.000Z'),
      to: new Date('2026-11-08T00:00:00.000Z'),
    });

    expect(result.observations).toEqual([]);
    expect(result.scores).toEqual([]);
    expect(result.metrics.turns).toBeUndefined();
  });

  it('fails with a timeout error when a Langfuse request rejects', async () => {
    const client = createLangfuseQueryClient({
      baseUrl: 'http://localhost:3100',
      publicKey: 'public',
      secretKey: 'secret',
      fetchFn: vi.fn<typeof fetch>().mockRejectedValue(new Error('network failure')),
    });

    await expect(
      client.read({
        from: new Date('2026-11-01T00:00:00.000Z'),
        to: new Date('2026-11-08T00:00:00.000Z'),
      }),
    ).rejects.toThrow();
  });

  it('rejects Langfuse HTTP errors and treats malformed response lists as empty', async () => {
    const client = createLangfuseQueryClient({
      baseUrl: 'http://localhost:3100',
      publicKey: 'public',
      secretKey: 'secret',
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 401 })),
    });
    await expect(
      client.read({
        from: new Date('2026-11-01T00:00:00.000Z'),
        to: new Date('2026-11-08T00:00:00.000Z'),
      }),
    ).rejects.toThrow('Langfuse request failed');

    const malformedClient = createLangfuseQueryClient({
      baseUrl: 'http://localhost:3100',
      publicKey: 'public',
      secretKey: 'secret',
      fetchFn: vi
        .fn<typeof fetch>()
        .mockImplementation(async () => new Response('{}', { status: 200 })),
    });
    const result = await malformedClient.read({
      from: new Date('2026-11-01T00:00:00.000Z'),
      to: new Date('2026-11-08T00:00:00.000Z'),
    });
    expect(result.observations).toEqual([]);
    expect(result.scores).toEqual([]);
  });

  it('uses global fetch by default and keeps scores attached to observation traces', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      const data = url.includes('/scores?')
        ? [
            {
              name: 'user-feedback',
              value: -1,
              subject: { kind: 'observation', id: 'obs', traceId: 'parent' },
            },
            { name: 'user-feedback', value: -1, subject: { kind: 'session', id: 'session' } },
            { name: 'user-feedback', value: -1 },
          ]
        : [];
      return new Response(JSON.stringify({ data }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchFn);
    const client = createLangfuseQueryClient({
      baseUrl: 'http://localhost:3100',
      publicKey: 'public',
      secretKey: 'secret',
    });
    const result = await client.read({
      from: new Date('2026-11-01T00:00:00.000Z'),
      to: new Date('2026-11-08T00:00:00.000Z'),
    });
    expect(result.scores.map((score) => score.traceId)).toEqual(['parent', undefined, undefined]);
    vi.unstubAllGlobals();
  });
});
