import { describe, expect, it } from 'vitest';

import { aggregatePerformance, buildDailyPerformance } from './performance-aggregate';

describe('performance metric aggregation', () => {
  it('uses aggregate buckets for totals and keeps an absent cache bucket null', () => {
    const interval = {
      from: new Date('2026-11-30T00:00:00.000Z'),
      to: new Date('2026-12-01T00:00:00.000Z'),
    };
    const data = {
      observations: [],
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
          metadata: { closed: false },
        },
        {
          name: 'agent-turn',
          startTime: '2026-11-30T11:00:00.000Z',
          level: 'ERROR',
          metadata: { closed: false },
        },
        {
          name: 'agent-turn',
          startTime: '2026-11-30T11:59:00.000Z',
          metadata: { closed: false },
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
});
