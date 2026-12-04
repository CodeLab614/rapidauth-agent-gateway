import { describe, expect, it } from 'vitest';

import { aggregatePerformance, buildDailyPerformance } from './performance-aggregate';

describe('performance metric aggregation', () => {
  it('uses Langfuse input token totals without adding cached buckets a second time', () => {
    // Defines the metric window for the aggregate and daily results.
    const interval = {
      from: new Date('2026-11-30T00:00:00.000Z'),
      to: new Date('2026-12-01T00:00:00.000Z'),
    };
    // Models the four preview generations reported by Langfuse v4.
    const data = {
      observations: [
        {
          name: 'chat anthropic claude-opus-5-5',
          usageDetails: {
            input: 4,
            input_cached_tokens: 0,
            input_cache_creation: 17_927,
            output: 167,
          },
        },
        {
          name: 'chat anthropic claude-opus-5-5',
          usageDetails: {
            input: 2,
            input_cached_tokens: 17_927,
            input_cache_creation: 4_925,
            output: 240,
          },
        },
        {
          name: 'chat anthropic claude-opus-5-5',
          usageDetails: {
            input: 4,
            input_cached_tokens: 17_927,
            input_cache_creation: 215,
            output: 125,
          },
        },
        {
          name: 'chat anthropic claude-opus-5-5',
          usageDetails: {
            input: 2,
            input_cached_tokens: 18_142,
            input_cache_creation: 445,
            output: 440,
          },
        },
      ],
      scores: [],
      metrics: {
        inputTokens: [{ sum_inputTokens: 77_520 }],
        cachedInputTokens: [{ usageType: 'input_cached_tokens', sum_usageByType: 53_996 }],
        'daily:inputTokens': [{ time_dimension: '2026-11-30', sum_inputTokens: 77_520 }],
        'daily:cachedInputTokens': [
          {
            time_dimension: '2026-11-30',
            usageType: 'input_cached_tokens',
            sum_usageByType: 53_996,
          },
        ],
      },
    };

    expect(aggregatePerformance(data, interval)).toMatchObject({
      inputTokens: 77_520,
      cachedInputTokens: 53_996,
    });
    expect(buildDailyPerformance(data, interval)[0]).toMatchObject({
      inputTokens: 77_520,
      cachedInputTokens: 53_996,
    });
  });

  it('sums cached buckets from observations only when the input metric is missing', () => {
    const interval = {
      from: new Date('2026-11-30T00:00:00.000Z'),
      to: new Date('2026-12-01T00:00:00.000Z'),
    };
    const data = {
      observations: [
        {
          name: 'chat anthropic claude-opus-5-5',
          startTime: '2026-11-30T12:00:00.000Z',
          usageDetails: { input: 4, input_cached_tokens: 3, input_cache_creation: 2 },
        },
      ],
      scores: [],
      metrics: {},
    };

    expect(aggregatePerformance(data, interval).inputTokens).toBe(9);
    expect(buildDailyPerformance(data, interval)[0]?.inputTokens).toBe(9);
  });

  it('uses aggregate buckets for totals and keeps an absent cache bucket null', () => {
    const interval = {
      from: new Date('2026-11-30T00:00:00.000Z'),
      to: new Date('2026-12-01T00:00:00.000Z'),
    };
    const data = {
      observations: [
        { name: 'agent-turn', metadata: { gatewayVersion: '0.6.0', rounds: 2 } },
        { name: 'agent-turn', metadata: { gatewayVersion: '0.6.0', rounds: 2 } },
      ],
      scores: [],
      metrics: {
        turns: [{ count_count: 4 }],
        totalTimeP95Ms: [{ p95_latency: 1 }],
        waitTimeP95Ms: [{ p95_latency: 0.2 }],
        dictationPartialP95Ms: [{ p95_latency: 0.1 }],
        inputTokens: [{ sum_inputTokens: 40 }],
        cachedInputTokens: [],
        totalCost: [{ sum_totalCost: 0.04 }],
        modelTimeMs: [{ sum_latency: 2 }],
        turnTimeMs: [{ sum_latency: 8 }],
        roundCount: [{ count_count: 8 }],
      },
    };

    const totals = aggregatePerformance(data, interval);
    const daily = buildDailyPerformance(data, interval);
    const missingCacheAmount = aggregatePerformance(
      {
        observations: [],
        scores: [],
        metrics: { cachedInputTokens: [{ usageType: 'input_cached_tokens' }] },
      },
      interval,
    );

    expect(totals).toMatchObject({
      turns: 4,
      inputTokens: 40,
      cachedInputTokens: null,
      modelShare: 0.25,
      avgRounds: 2,
    });
    expect(daily[0]?.cachedInputTokens).toBeNull();
    expect(missingCacheAmount.cachedInputTokens).toBeNull();
  });

  it('adds aged unclosed turns to the Metrics API error count without double counting errors', () => {
    const interval = {
      from: new Date('2026-11-30T00:00:00.000Z'),
      to: new Date('2026-11-30T12:00:00.000Z'),
    };
    const data = {
      observations: [
        {
          name: 'agent-turn',
          startTime: '2026-11-30T11:00:00.000Z',
          metadata: { gatewayVersion: '0.6.0', closed: false },
        },
        {
          name: 'agent-turn',
          startTime: '2026-11-30T11:00:00.000Z',
          level: 'ERROR',
          metadata: { gatewayVersion: '0.6.0', closed: false },
        },
        {
          name: 'agent-turn',
          startTime: '2026-11-30T11:59:00.000Z',
          metadata: { gatewayVersion: '0.6.0', closed: false },
        },
      ],
      scores: [],
      metrics: {
        turns: [{ count_count: 3 }],
        unansweredTurns: [{ count_count: 1 }],
        'daily:unansweredTurns': [{ time_dimension: '2026-11-30', count_count: 1 }],
        'daily:turns': [{ time_dimension: '2026-11-30', count_count: 3 }],
      },
    };

    const totals = aggregatePerformance(data, interval);
    const daily = buildDailyPerformance(data, interval);

    expect(totals.unansweredTurns).toBe(2);
    expect(daily[0]?.unansweredTurns).toBe(2);
  });

  it('pre-0.6.0 turns are not counted as not_closed', () => {
    const interval = {
      from: new Date('2026-11-30T00:00:00.000Z'),
      to: new Date('2026-11-30T12:00:00.000Z'),
    };
    const data = {
      observations: [
        {
          name: 'agent-turn',
          startTime: '2026-11-30T10:00:00.000Z',
          endTime: '2026-11-30T11:00:00.000Z',
          level: 'ERROR',
          metadata: { gatewayVersion: '0.5.0', closed: false, rounds: 4 },
        },
      ],
      scores: [],
      metrics: { totalTimeP95Ms: [{ p95_latency: 3600 }], roundCount: [{ count_count: 4 }] },
    };

    const totals = aggregatePerformance(data, interval);
    const daily = buildDailyPerformance(data, interval);

    expect(totals.unansweredTurns).toBe(0);
    expect(totals.totalTimeP95Ms).toBeNull();
    expect(totals.avgRounds).toBe(0);
    expect(daily[0]?.unansweredTurns).toBe(0);
  });

  it('totalTime uses only closed turns', () => {
    const interval = {
      from: new Date('2026-11-30T00:00:00.000Z'),
      to: new Date('2026-12-01T00:00:00.000Z'),
    };
    const data = {
      observations: [
        {
          name: 'agent-turn',
          startTime: '2026-11-30T10:00:00.000Z',
          endTime: '2026-11-30T10:00:08.000Z',
          metadata: { gatewayVersion: '0.6.0', closed: true, totalMs: 8_000 },
        },
        {
          name: 'agent-turn',
          startTime: '2026-11-30T10:00:00.000Z',
          endTime: '2026-11-30T11:00:00.000Z',
          metadata: { gatewayVersion: '0.6.0', closed: false, totalMs: 3_600_000 },
        },
      ],
      scores: [],
      metrics: { totalTimeP95Ms: [{ p95_latency: 3600 }] },
    };

    expect(aggregatePerformance(data, interval).totalTimeP95Ms).toBe(8_000);
    expect(buildDailyPerformance(data, interval)[0]?.totalTimeP95Ms).toBe(8_000);
  });

  it('p95 fields are null without observations', () => {
    const interval = {
      from: new Date('2026-11-30T00:00:00.000Z'),
      to: new Date('2026-12-01T00:00:00.000Z'),
    };
    const data = { observations: [], scores: [], metrics: {} };
    const totals = aggregatePerformance(data, interval);
    const daily = buildDailyPerformance(data, interval);

    expect(totals.waitTimeP95Ms).toBeNull();
    expect(totals.totalTimeP95Ms).toBeNull();
    expect(totals.dictationPartialP95Ms).toBeNull();
    expect(daily[0]?.waitTimeP95Ms).toBeNull();
    expect(daily[0]?.totalTimeP95Ms).toBeNull();
    expect(daily[0]?.dictationPartialP95Ms).toBeNull();
  });
});
