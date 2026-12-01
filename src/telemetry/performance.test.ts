import { describe, expect, it } from 'vitest';

import { buildPerformanceResponse, getPerformanceWindow } from './performance';

describe('performance response', () => {
  it('builds current and previous windows of equal duration', () => {
    const now = new Date('2026-11-30T12:00:00.000Z');
    const current = getPerformanceWindow('7d', now);
    const previous = getPerformanceWindow('7d', current.from);

    expect(current.to).toEqual(now);
    expect(current.from.getTime() - previous.from.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
    expect(previous.to).toEqual(current.from);
  });

  it.each(['30d', '90d'] as const)('builds a %s window', (range) => {
    const current = getPerformanceWindow(range, new Date('2026-11-30T12:00:00.000Z'));
    expect(current.to.getTime() - current.from.getTime()).toBe(
      Number.parseInt(range, 10) * 86_400_000,
    );
  });

  it('returns unavailable without Langfuse configuration', async () => {
    const result = await buildPerformanceResponse({
      range: '7d',
      now: new Date(),
      environment: undefined,
    });

    expect(result).toEqual({ ok: true, available: false, reason: 'not_configured' });
  });

  it('builds the exact public response without including message text', async () => {
    const observations = [
      {
        id: 'turn',
        traceId: 'turn',
        name: 'agent-turn',
        userId: 'a'.repeat(64),
        startTime: '2026-11-29T00:00:00.000Z',
        endTime: '2026-11-29T00:00:15.000Z',
        metadata: {
          closed: true,
          gatewayVersion: '0.6.0',
          totalMs: 15_000,
          rounds: 3,
          userText: 'private text',
        },
        level: 'DEFAULT',
      },
      {
        id: 'tool',
        traceId: 'turn',
        name: 'tool:update',
        startTime: '2026-11-29T00:00:00.000Z',
        endTime: '2026-11-29T00:00:01.000Z',
        metadata: { effect: 'read', outcome: 'failed' },
        level: 'ERROR',
      },
      {
        id: 'write',
        traceId: 'turn',
        name: 'tool:save',
        startTime: '2026-11-29T00:00:00.000Z',
        endTime: '2026-11-29T00:00:01.000Z',
        metadata: { effect: 'write', outcome: 'failed', actionName: 'save' },
        level: 'ERROR',
      },
    ];
    const scores = [
      {
        id: 'score',
        traceId: 'turn',
        name: 'user-feedback',
        value: -1,
        comment: 'Needs help',
        timestamp: '2026-11-29T00:00:00.000Z',
        userId: 'a'.repeat(64),
      },
    ];
    const source = { observations, scores, metrics: {} };
    const result = await buildPerformanceResponse({
      range: '7d',
      now: new Date('2026-11-30T12:00:00.000Z'),
      environment: 'preview',
      query: async (from) =>
        from.getTime() < new Date('2026-11-23T12:00:00.000Z').getTime()
          ? { observations: [], scores: [], metrics: {} }
          : source,
    });

    expect(result.ok && result.available).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private text');
    if (result.ok && result.available) {
      expect(result.allEnvironments).toBe(false);
      expect(result.current.writeAttempts).toBe(1);
      expect(result.current.writeFailures).toBe(1);
      expect(result.reviewTurns[0]).toMatchObject({
        turnId: 'turn',
        userId: 'a'.repeat(64),
        reason: 'dislike',
      });
      expect(result.recentDislikeComments).toEqual([
        { userId: 'a'.repeat(64), comment: 'Needs help', at: '2026-11-29T00:00:00.000Z' },
      ]);
    }
  });

  it('counts unclosed turns older than five minutes as not_closed', async () => {
    const result = await buildPerformanceResponse({
      range: 'today',
      now: new Date('2026-11-30T12:10:00.000Z'),
      environment: 'preview',
      query: async () => ({
        observations: [
          {
            id: 'old',
            traceId: 'old',
            name: 'agent-turn',
            startTime: '2026-11-30T12:00:00.000Z',
            metadata: { closed: false, gatewayVersion: '0.6.0' },
            userId: 'b'.repeat(64),
          },
        ],
        scores: [],
        metrics: {},
      }),
    });

    if (result.ok && result.available)
      expect(result.errorReasons).toContainEqual({ errorCode: 'not_closed', count: 1 });
  });

  it('applies the time and severity review ordering and caps the list at ten', async () => {
    const observations = Array.from({ length: 12 }, (_, index) => ({
      id: String(index),
      traceId: String(index),
      name: 'agent-turn',
      userId: 'c'.repeat(64),
      startTime: new Date(Date.UTC(2026, 10, 29, 0, index)).toISOString(),
      endTime: new Date(Date.UTC(2026, 10, 29, 0, index, 20)).toISOString(),
      level: index === 0 ? 'ERROR' : 'DEFAULT',
      metadata: { closed: true, gatewayVersion: '0.6.0', totalMs: 20_000, rounds: 3 },
    }));
    const result = await buildPerformanceResponse({
      range: '7d',
      now: new Date('2026-11-30T12:00:00.000Z'),
      environment: undefined,
      query: async () => ({ observations, scores: [], metrics: {} }),
    });

    if (result.ok && result.available) {
      expect(result.reviewTurns).toHaveLength(10);
      expect(result.reviewTurns[0]?.reason).toBe('error');
    }
  });

  it('modelShare is a 0..1 fraction of model time over turn time', async () => {
    const data = {
      observations: [
        {
          name: 'agent-turn',
          traceId: 'turn-a',
          userId: 'a'.repeat(64),
          startTime: '2026-11-29T01:00:00.000Z',
          endTime: '2026-11-29T01:00:08.000Z',
          metadata: { closed: true, gatewayVersion: '0.6.0', rounds: 2 },
        },
        {
          name: 'turn:first-text',
          startTime: '2026-11-29T01:00:00.000Z',
          endTime: '2026-11-29T01:00:02.000Z',
        },
        {
          name: 'chat model-a',
          model: 'model-a',
          totalCost: 0.25,
          usageDetails: { input: 10, input_cached_tokens: 4, input_cache_creation: 3 },
        },
        {
          name: 'chat model-b',
          model: 'model-b',
          totalCost: 0.75,
          usageDetails: { input: 20, input_cached_tokens: 6 },
        },
        {
          name: 'dictation:partial',
          startTime: '2026-11-29T01:00:00.000Z',
          endTime: '2026-11-29T01:00:00.300Z',
        },
        { name: 'tool:write-one', metadata: { effect: 'write', outcome: 'not_allowed' } },
        {
          name: 'tool:write-two',
          metadata: { effect: 'write', outcome: 'failed', actionName: 'write-two' },
        },
        {
          name: 'tool:write-three',
          metadata: { effect: 'write', outcome: 'confirmation_required', toolCallId: 'write-call' },
        },
        {
          name: 'confirmation:write-three',
          metadata: { outcome: 'failed', toolCallId: 'write-call' },
        },
        { name: 'confirmation:unknown', metadata: { outcome: 'failed' } },
        {
          name: 'confirmation:read-only',
          level: 'ERROR',
          metadata: { effect: 'read', outcome: 'failed', toolCallId: 'read-call' },
        },
      ],
      scores: [
        { name: 'user-feedback', value: 1, timestamp: '2026-11-29T01:00:00.000Z' },
        {
          name: 'user-feedback',
          value: -1,
          timestamp: '2026-11-29T02:00:00.000Z',
          comment: 'Recent',
          traceId: 'turn-a',
        },
        {
          name: 'other-score',
          value: -1,
          timestamp: '2026-11-29T02:00:00.000Z',
          comment: 'ignored',
        },
        { name: 'user-feedback', value: -1, timestamp: '2026-10-29T02:00:00.000Z' },
      ],
      metrics: {
        turns: [null],
        totalTimeP95Ms: [],
        waitTimeP95Ms: [{ p95_latency: 0.5 }],
        dictationPartialP95Ms: [{ p95_latency: 0.3 }],
        inputTokens: [{ sum_inputTokens: 30 }],
        cachedInputTokens: [{ usageType: 'input_cached_tokens', sum_usageByType: 10 }],
        modelTimeMs: [{ sum_latency: 4 }],
        turnTimeMs: [{ sum_latency: 8 }],
        totalCost: [{ sum_totalCost: 1 }],
        feedbackCount: [{ count_count: 2 }],
        dislikeCount: [{ count_count: 1 }],
        'daily:waitTimeP95Ms': [{ time_dimension: '2026-11-29', p95_latency: 0.45 }],
        'daily:totalTimeP95Ms': [{ time_dimension: '2026-11-29', p95_latency: 8 }],
        'daily:totalCost': [{ time_dimension: '2026-11-29', sum_totalCost: 1 }],
        'daily:inputTokens': [{ time_dimension: '2026-11-29', sum_inputTokens: 30 }],
        'daily:cachedInputTokens': [
          { time_dimension: '2026-11-29', usageType: 'input_cached_tokens', sum_usageByType: 10 },
        ],
        'daily:feedbackCount': [{ time_dimension: '2026-11-29', count_count: 2 }],
        'daily:dislikeCount': [{ time_dimension: '2026-11-29', count_count: 1 }],
        'daily:dictationPartialP95Ms': [{ time_dimension: '2026-11-29', p95_latency: 0.25 }],
      },
    };
    const result = await buildPerformanceResponse({
      range: '7d',
      now: new Date('2026-11-30T12:00:00.000Z'),
      environment: undefined,
      query: async (from) =>
        from.getTime() < new Date('2026-11-23T12:00:00.000Z').getTime()
          ? { observations: [], scores: [], metrics: {} }
          : data,
    });
    if (result.ok && result.available) {
      expect(result.current).toMatchObject({
        turns: 1,
        waitTimeP95Ms: 500,
        totalTimeP95Ms: 8_000,
        dictationPartialP95Ms: 300,
        inputTokens: 30,
        cachedInputTokens: 10,
        totalCost: 1,
        feedbackCount: 2,
        dislikeCount: 1,
        writeAttempts: 3,
        writeFailures: 3,
      });
      expect(result.current.modelShare).toBe(0.5);
      expect(result.daily.find((day) => day.day === '2026-11-29')).toMatchObject({
        waitTimeP95Ms: 450,
        totalTimeP95Ms: 8_000,
        inputTokens: 30,
        totalCost: 1,
        feedbackCount: 2,
        dislikeCount: 1,
        dictationPartialP95Ms: 250,
      });
      expect(result.failingActions).toEqual(
        expect.arrayContaining([
          { actionName: 'write-one', failures: 1, attempts: 1 },
          { actionName: 'write-two', failures: 1, attempts: 1 },
          { actionName: 'write-three', failures: 1, attempts: 1 },
        ]),
      );
      expect(result.recentDislikeComments).toEqual([
        { userId: 'a'.repeat(64), comment: 'Recent', at: '2026-11-29T02:00:00.000Z' },
      ]);
    }
  });

  it('cachedInputTokens is null when no generation reports cache', async () => {
    const result = await buildPerformanceResponse({
      range: 'today',
      now: new Date('2026-11-30T12:00:00.000Z'),
      environment: 'preview',
      query: async () => ({
        observations: Array.from({ length: 100 }, (_, index) =>
          index % 2 === 0
            ? {
                name: 'agent-turn',
                startTime: '2026-11-30T10:00:00.000Z',
                endTime: '2026-11-30T10:00:05.000Z',
                metadata: { closed: true },
              }
            : {
                name: 'chat model',
                usageDetails: { input: 1, input_cached_tokens: 1 },
                totalCost: 1,
              },
        ),
        scores: [],
        metrics: { cachedInputTokens: [], 'daily:cachedInputTokens': [] },
      }),
    });

    if (result.ok && result.available) {
      expect(result.current.cachedInputTokens).toBeNull();
      expect(result.daily.every((day) => day.cachedInputTokens === null)).toBe(true);
    }
  });

  it('totals come from metrics API, not from the 100-row observation list', async () => {
    const result = await buildPerformanceResponse({
      range: 'today',
      now: new Date('2026-11-30T12:00:00.000Z'),
      environment: 'preview',
      query: async () => ({
        observations: [],
        scores: [],
        metrics: {
          turns: [{ count_count: 25 }],
          inputTokens: [{ sum_inputTokens: 600 }],
          cachedInputTokens: [{ sum_usageByType: 100, usageType: 'input_cached_tokens' }],
          totalCost: [{ sum_totalCost: 2.5 }],
          feedbackCount: [{ count_count: 10 }],
          dislikeCount: [{ count_count: 2 }],
          dictationSessions: [{ count_count: 3 }],
          totalTimeP95Ms: [{ p95_latency: 4 }],
          waitTimeP95Ms: [{ p95_latency: 0.2 }],
          dictationPartialP95Ms: [{ p95_latency: 0.1 }],
          modelTimeMs: [{ sum_latency: 10 }],
          turnTimeMs: [{ sum_latency: 100 }],
        },
      }),
    });

    if (result.ok && result.available)
      expect(result.current).toMatchObject({
        turns: 25,
        inputTokens: 600,
        cachedInputTokens: 100,
        totalCost: 2.5,
        feedbackCount: 10,
        dislikeCount: 2,
        dictationSessions: 3,
        modelShare: 0.1,
      });
  });

  it('covers fallback metrics, error reasons, missing score identity, and empty review cases', async () => {
    const result = await buildPerformanceResponse({
      range: 'today',
      now: new Date('2026-11-30T12:00:00.000Z'),
      environment: 'preview',
      query: async () => ({
        observations: [
          {
            name: 'agent-turn',
            traceId: 'explicit',
            startTime: '2026-11-30T11:50:00.000Z',
            level: 'ERROR',
            metadata: { gatewayVersion: '0.6.0', errorCode: 'key_invalid', closed: true },
          },
          {
            name: 'agent-turn',
            traceId: 'aborted',
            startTime: '2026-11-30T11:50:00.000Z',
            metadata: { gatewayVersion: '0.6.0', aborted: true, closed: true },
          },
          {
            name: 'agent-turn',
            traceId: 'open',
            startTime: '2026-11-30T11:50:00.000Z',
            metadata: { gatewayVersion: '0.6.0', closed: false },
          },
          {
            name: 'agent-turn',
            traceId: 'invalid-date',
            startTime: 'invalid',
            metadata: { gatewayVersion: '0.6.0', closed: false },
          },
          {
            name: 'agent-turn',
            traceId: 'quiet',
            startTime: '2026-11-30T11:55:00.000Z',
            metadata: { gatewayVersion: '0.6.0', closed: true },
          },
          {
            name: 'agent-turn',
            traceId: 'many-rounds',
            sessionId: 'session',
            metadata: { gatewayVersion: '0.6.0', closed: true, rounds: 3 },
          },
          {
            name: 'agent-turn',
            traceId: 'old-error',
            startTime: '2026-11-30T10:00:00.000Z',
            level: 'ERROR',
            metadata: { gatewayVersion: '0.5.0', errorCode: 'provider_error' },
          },
          {
            name: 'agent-turn',
            traceId: 'missing-time',
            metadata: { gatewayVersion: '0.6.0', closed: false },
          },
          { name: 'not-a-turn' },
          { name: 'tool:no-effect', metadata: { effect: 'read', outcome: 'failed' } },
          {
            name: 'tool:no-effect',
            metadata: { effect: 'write', actionName: '', outcome: 'completed' },
          },
          {
            name: 'chat no-model',
            totalCost: 'unknown' as unknown as number,
            usageDetails: { input: 'bad', input_cached_tokens: NaN },
          },
          { name: 'dictation:partial', startTime: '2026-11-30T11:00:00.000Z' },
        ],
        scores: [
          {
            name: 'user-feedback',
            value: -1,
            userId: 'd'.repeat(64),
            comment: 'No identity',
            timestamp: '2026-11-30T10:00:00.000Z',
          },
          { name: 'user-feedback', value: -1, userId: 'e'.repeat(64), comment: 'No timestamp' },
          {
            name: 'user-feedback',
            value: -1,
            userId: 'f'.repeat(64),
            comment: 'Earlier',
            timestamp: '2026-11-30T09:00:00.000Z',
          },
          { name: 'user-feedback', value: -1, comment: 'Missing identity' },
          { name: 'user-feedback', value: -1, comment: '', userId: 'd'.repeat(64) },
          { name: 'user-feedback', value: 'bad' as unknown as number },
          {
            name: 'user-feedback',
            value: -1,
            timestamp: '2026-11-30T11:00:00.000Z',
            traceId: 'open',
          },
        ],
        metrics: {
          turns: [],
          totalTimeP95Ms: [{}],
          waitTimeP95Ms: [{ p95_latency: 'bad' }],
          'daily:totalCost': [null],
          'daily:inputTokens': [],
          'daily:feedbackCount': [],
          'daily:dislikeCount': [],
          'daily:dictationPartialP95Ms': [],
        },
      }),
    });
    if (result.ok && result.available) {
      expect(result.current).toMatchObject({
        turns: 8,
        unansweredTurns: 3,
        inputTokens: 0,
        cachedInputTokens: null,
        totalCost: 0,
        modelShare: 0,
        avgRounds: 3 / 7,
      });
      expect(result.errorReasons).toEqual(
        expect.arrayContaining([
          { errorCode: 'key_invalid', count: 1 },
          { errorCode: 'provider_error', count: 1 },
          { errorCode: 'not_closed', count: 1 },
        ]),
      );
      expect(result.recentDislikeComments).toEqual([
        { userId: 'd'.repeat(64), comment: 'No identity', at: '2026-11-30T10:00:00.000Z' },
        { userId: 'f'.repeat(64), comment: 'Earlier', at: '2026-11-30T09:00:00.000Z' },
        { userId: 'e'.repeat(64), comment: 'No timestamp', at: '' },
      ]);
      expect(result.reviewTurns.map((item) => item.reason)).toContain('error');
      expect(result.reviewTurns).not.toContainEqual(
        expect.objectContaining({ turnId: 'old-error', reason: 'error' }),
      );
      expect(result.reviewTurns).toContainEqual(
        expect.objectContaining({
          turnId: 'many-rounds',
          reason: 'many_rounds',
          sessionId: 'session',
          startedAt: '',
          rounds: 3,
        }),
      );
      expect(result.daily.every((day) => day.totalCost === 0)).toBe(true);
    }
  });
});
