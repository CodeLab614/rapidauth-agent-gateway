import type {
  LangfuseObservation,
  LangfusePerformanceData,
  PerformanceInterval,
} from './langfuse-query';
import type { PerformanceDay, PerformanceTotals } from './performance';

/** Aggregates supplied by the Metrics API for one reporting period. */
export function aggregatePerformance(
  data: LangfusePerformanceData,
  interval: PerformanceInterval,
): PerformanceTotals {
  const turns = data.observations.filter((item) => item.name === 'agent-turn');
  const generations = data.observations.filter((item) => item.name?.startsWith('chat '));
  const feedback = data.scores.filter((item) => item.name === 'user-feedback');
  const metrics = data.metrics;
  const turnsCount = metricNumber(metrics, 'turns', 'count_count') ?? turns.length;
  const customFailures = getWriteCounts(data.observations);
  return {
    turns: turnsCount,
    waitTimeP95Ms:
      metricDuration(metrics, 'waitTimeP95Ms', 'p95_latency') ??
      percentile(
        data.observations.filter((item) => item.name === 'turn:first-text').map(durationMs),
      ),
    totalTimeP95Ms:
      metricDuration(metrics, 'totalTimeP95Ms', 'p95_latency') ?? percentile(turns.map(durationMs)),
    unansweredTurns:
      metricNumber(metrics, 'unansweredTurns', 'count_count') !== undefined
        ? metricNumber(metrics, 'unansweredTurns', 'count_count')! +
          countUnclosed(data.observations, interval.to)
        : getUnansweredCount(data.observations, interval.to),
    writeAttempts: customFailures.attempts,
    writeFailures: customFailures.failures,
    feedbackCount: metricNumber(metrics, 'feedbackCount', 'count_count') ?? feedback.length,
    dislikeCount:
      metricNumber(metrics, 'dislikeCount', 'count_count') ??
      feedback.filter((item) => item.value === -1).length,
    dictationSessions:
      metricNumber(metrics, 'dictationSessions', 'count_count') ??
      data.observations.filter((item) => item.name === 'dictation-session').length,
    dictationPartialP95Ms:
      metricDuration(metrics, 'dictationPartialP95Ms', 'p95_latency') ??
      percentile(
        data.observations.filter((item) => item.name === 'dictation:partial').map(durationMs),
      ),
    inputTokens:
      metricNumber(metrics, 'inputTokens', 'sum_inputTokens') ?? sumUsage(generations, ['input']),
    cachedInputTokens: metricUsageType(metrics.cachedInputTokens, [
      'input_cached_tokens',
      'input_cached',
    ]),
    totalCost: metricNumber(metrics, 'totalCost', 'sum_totalCost') ?? sumCost(generations),
    modelShare: getModelShare(metrics, turnsCount),
    avgRounds:
      turnsCount === 0
        ? 0
        : (metricNumber(metrics, 'roundCount', 'count_count') ??
            turns.reduce((total, item) => total + metadataNumber(item, 'rounds'), 0)) / turnsCount,
  };
}

/** Builds daily chart rows from metrics, using observations only for metadata-only fields. */
export function buildDailyPerformance(
  data: LangfusePerformanceData,
  interval: PerformanceInterval,
): PerformanceDay[] {
  const days: PerformanceDay[] = [];
  const firstDay = new Date(interval.from);
  firstDay.setUTCHours(0, 0, 0, 0);
  for (const cursor = firstDay; cursor < interval.to; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const day = cursor.toISOString().slice(0, 10);
    const rows = data.observations.filter((item) => item.startTime?.startsWith(day));
    const turns = rows.filter((item) => item.name === 'agent-turn');
    const feedback = data.scores.filter(
      (item) => item.timestamp?.startsWith(day) && item.name === 'user-feedback',
    );
    const cacheMetric = metricDailyRows(data.metrics, 'cachedInputTokens', day);
    days.push({
      day,
      waitTimeP95Ms:
        metricDailyDuration(data.metrics, 'waitTimeP95Ms', day) ??
        percentile(rows.filter((item) => item.name === 'turn:first-text').map(durationMs)),
      totalTimeP95Ms:
        metricDailyDuration(data.metrics, 'totalTimeP95Ms', day) ??
        percentile(turns.map(durationMs)),
      unansweredTurns:
        metricDailyNumber(data.metrics, 'unansweredTurns', day, 'count_count') !== undefined
          ? metricDailyNumber(data.metrics, 'unansweredTurns', day, 'count_count')! +
            countUnclosed(rows, interval.to)
          : getUnansweredCount(rows, interval.to),
      turns: metricDailyNumber(data.metrics, 'turns', day, 'count_count') ?? turns.length,
      totalCost:
        metricDailyNumber(data.metrics, 'totalCost', day, 'sum_totalCost') ??
        sumCost(rows.filter((item) => item.name?.startsWith('chat '))),
      cachedInputTokens: metricUsageType(cacheMetric, ['input_cached_tokens', 'input_cached']),
      inputTokens:
        metricDailyNumber(data.metrics, 'inputTokens', day, 'sum_inputTokens') ??
        sumUsage(
          rows.filter((item) => item.name?.startsWith('chat ')),
          ['input'],
        ),
      dislikeCount:
        metricDailyNumber(data.metrics, 'dislikeCount', day, 'count_count') ??
        feedback.filter((item) => item.value === -1).length,
      feedbackCount:
        metricDailyNumber(data.metrics, 'feedbackCount', day, 'count_count') ?? feedback.length,
      dictationPartialP95Ms:
        metricDailyDuration(data.metrics, 'dictationPartialP95Ms', day) ??
        percentile(rows.filter((item) => item.name === 'dictation:partial').map(durationMs)),
    });
  }
  return days;
}

// Counts custom write metadata that the Langfuse Metrics API cannot filter by.
function getWriteCounts(observations: LangfuseObservation[]) {
  const writes = observations.filter(
    (item) => item.name?.startsWith('tool:') && item.metadata?.effect === 'write',
  );
  const writeCallIds = new Set(
    writes
      .map((item) => stringValue(item.metadata?.toolCallId))
      .filter((id): id is string => id !== undefined),
  );
  const failedConfirmations = observations.filter(
    (item) =>
      item.name?.startsWith('confirmation:') &&
      item.metadata?.outcome === 'failed' &&
      writeCallIds.has(stringValue(item.metadata?.toolCallId) ?? ''),
  );
  return {
    attempts: writes.length,
    failures: writes.filter(isError).length + failedConfirmations.length,
  };
}

// Counts error turns and unclosed turns older than five minutes when metadata metrics are absent.
function getUnansweredCount(observations: LangfuseObservation[], now: Date): number {
  return observations.filter((item) => {
    if (item.name !== 'agent-turn') return false;
    if (isError(item)) return true;
    if (item.metadata?.closed === true || !item.startTime) return false;
    const startedAt = new Date(item.startTime).getTime();
    return Number.isFinite(startedAt) && startedAt <= now.getTime() - 300_000;
  }).length;
}

// Counts only aged open turns so metric-reported ERROR turns are not counted twice.
function countUnclosed(observations: LangfuseObservation[], now: Date): number {
  return observations.filter((item) => {
    if (
      item.name !== 'agent-turn' ||
      item.metadata?.closed === true ||
      isError(item) ||
      !item.startTime
    )
      return false;
    const startedAt = new Date(item.startTime).getTime();
    return Number.isFinite(startedAt) && startedAt <= now.getTime() - 300_000;
  }).length;
}

// Reads the matching aggregate value from a metric bucket list.
function metricNumber(
  metrics: Record<string, unknown>,
  name: string,
  field: string,
): number | undefined {
  const rows = metrics[name];
  if (!Array.isArray(rows) || rows.length === 0 || !isRecord(rows[0])) return undefined;
  return numberValue(rows[0][field]);
}

// Converts a duration metric in seconds to the response's milliseconds.
function metricDuration(
  metrics: Record<string, unknown>,
  name: string,
  field: string,
): number | undefined {
  const value = metricNumber(metrics, name, field);
  return value === undefined ? undefined : value * 1000;
}

// Reads the value for one day from a daily metric.
function metricDailyNumber(
  metrics: Record<string, unknown>,
  name: string,
  day: string,
  field: string,
): number | undefined {
  const rows = metrics[`daily:${name}`];
  if (!Array.isArray(rows)) return undefined;
  const match = rows.find((row) => isRecord(row) && row.time_dimension === day);
  return isRecord(match) ? numberValue(match[field]) : undefined;
}

// Returns all buckets for a selected day from a daily metric.
function metricDailyRows(metrics: Record<string, unknown>, name: string, day: string): unknown[] {
  const rows = metrics[`daily:${name}`];
  return Array.isArray(rows)
    ? rows.filter((row) => isRecord(row) && row.time_dimension === day)
    : [];
}

// Reads a daily duration metric and converts seconds to milliseconds.
function metricDailyDuration(
  metrics: Record<string, unknown>,
  name: string,
  day: string,
): number | undefined {
  const value = metricDailyNumber(metrics, name, day, 'p95_latency');
  return value === undefined ? undefined : value * 1000;
}

// Finds the cached-input usage bucket, preserving absence as null.
function metricUsageType(value: unknown, usageTypes: string[]): number | null {
  if (!Array.isArray(value)) return null;
  const row = value.find((item) => isRecord(item) && usageTypes.includes(String(item.usageType)));
  return isRecord(row) ? (numberValue(row.sum_usageByType) ?? null) : null;
}

// Calculates model generation time as a fraction of total turn time.
function getModelShare(metrics: Record<string, unknown>, turns: number): number {
  if (turns === 0) return 0;
  const modelTime = metricNumber(metrics, 'modelTimeMs', 'sum_latency') ?? 0;
  const turnTime = metricNumber(metrics, 'turnTimeMs', 'sum_latency') ?? 0;
  return turnTime > 0 ? modelTime / turnTime : 0;
}

// Sums the first available usage field across the bounded observation set.
function sumUsage(observations: LangfuseObservation[], keys: string[]): number {
  return observations.reduce(
    (total, item) =>
      total + keys.reduce((value, key) => value + (numberValue(item.usageDetails?.[key]) ?? 0), 0),
    0,
  );
}

// Sums generation cost from the bounded observation set.
function sumCost(observations: LangfuseObservation[]): number {
  return observations.reduce((total, item) => total + (numberValue(item.totalCost) ?? 0), 0);
}

// Calculates the nearest-rank 95th percentile.
function percentile(values: number[]): number {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!;
}

// Returns a non-negative observation duration in milliseconds.
function durationMs(item: LangfuseObservation): number {
  if (!item.startTime || !item.endTime) return 0;
  return Math.max(0, new Date(item.endTime).getTime() - new Date(item.startTime).getTime());
}

// Reads a finite numeric metadata value or zero.
function metadataNumber(item: LangfuseObservation, key: string): number {
  return numberValue(item.metadata?.[key]) ?? 0;
}

// Identifies error turns and failed or disallowed write events.
function isError(item: LangfuseObservation): boolean {
  return (
    item.level === 'ERROR' ||
    item.metadata?.aborted === true ||
    item.metadata?.outcome === 'failed' ||
    item.metadata?.outcome === 'not_allowed'
  );
}

// Narrows a value to a finite number.
function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

// Narrows JSON objects without accepting arrays or null.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Reads non-empty strings from metadata.
function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
