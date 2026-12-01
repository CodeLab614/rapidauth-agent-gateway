import { describe, expect, it } from 'vitest';

import type { PerformanceResponse as GatewayPerformanceResponse } from '../telemetry/performance';
import type { PluginPerformanceResponse } from './plugin-performance-contract';

describe('plugin performance response contract', () => {
  it('matches every field in the plugin PerformanceResponse contract', async () => {
    const result: GatewayPerformanceResponse = {
      ok: true,
      available: true,
      range: '7d',
      from: '2026-11-23T00:00:00.000Z',
      to: '2026-11-30T00:00:00.000Z',
      current: {
        turns: 1,
        waitTimeP95Ms: 2,
        totalTimeP95Ms: 3,
        unansweredTurns: 0,
        writeAttempts: 0,
        writeFailures: 0,
        feedbackCount: 0,
        dislikeCount: 0,
        dictationSessions: 0,
        dictationPartialP95Ms: 0,
        inputTokens: 4,
        cachedInputTokens: null,
        totalCost: 0.1,
        modelShare: 0.25,
        avgRounds: 1,
      },
      previous: {
        turns: 0,
        waitTimeP95Ms: null,
        totalTimeP95Ms: null,
        unansweredTurns: 0,
        writeAttempts: 0,
        writeFailures: 0,
        feedbackCount: 0,
        dislikeCount: 0,
        dictationSessions: 0,
        dictationPartialP95Ms: null,
        inputTokens: 0,
        cachedInputTokens: null,
        totalCost: 0,
        modelShare: 0,
        avgRounds: 0,
      },
      daily: [
        {
          day: '2026-11-29',
          waitTimeP95Ms: 2,
          totalTimeP95Ms: 3,
          unansweredTurns: 0,
          turns: 1,
          totalCost: 0.1,
          cachedInputTokens: null,
          inputTokens: 4,
          dislikeCount: 0,
          feedbackCount: 0,
          dictationPartialP95Ms: null,
        },
      ],
      failingActions: [{ actionName: 'users.write', failures: 1, attempts: 2 }],
      errorReasons: [{ errorCode: 'provider_error', count: 1 }],
      reviewTurns: [
        {
          turnId: 'turn',
          sessionId: 'session',
          userId: 'a'.repeat(64),
          startedAt: '2026-11-29T00:00:00.000Z',
          reason: 'slow',
          totalMs: 11_000,
        },
      ],
      recentDislikeComments: [{ userId: 'a'.repeat(64), comment: 'Needs work', at: '2026-11-29' }],
      allEnvironments: false,
    };
    const pluginResponse: PluginPerformanceResponse = result;

    expect(pluginResponse.current.modelShare).toBeGreaterThanOrEqual(0);
    expect(pluginResponse.current.modelShare).toBeLessThanOrEqual(1);
    expect(pluginResponse.daily[0]?.cachedInputTokens).toBeNull();
  });
});
