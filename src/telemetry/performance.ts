import type {
  LangfuseObservation,
  LangfusePerformanceData,
  LangfuseScore,
  PerformanceInterval,
} from './langfuse-query';

// Supported performance summary periods.
export const PERFORMANCE_RANGES = ['today', '7d', '30d', '90d'] as const;

// A period selected by the administrator.
export type PerformanceRange = (typeof PERFORMANCE_RANGES)[number];

// Aggregate metrics for one time period.
export interface PerformanceTotals {
  turns: number;
  waitTimeP95Ms: number;
  totalTimeP95Ms: number;
  unansweredTurns: number;
  writeAttempts: number;
  writeFailures: number;
  feedbackCount: number;
  dislikeCount: number;
  dictationSessions: number;
  dictationPartialP95Ms: number;
  inputTokens: number;
  cachedInputTokens: number;
  totalCost: number;
  modelShare: Array<{ model: string; count: number; share: number }>;
  avgRounds: number;
}

// One daily data point for trend charts.
export interface PerformanceDay {
  day: string;
  waitTimeP95Ms: number;
  totalTimeP95Ms: number;
  unansweredTurns: number;
  turns: number;
  totalCost: number;
  cachedInputTokens: number;
  inputTokens: number;
  dislikeCount: number;
  feedbackCount: number;
  dictationPartialP95Ms: number;
}

// Review item from one problematic user turn.
export interface ReviewTurn {
  turnId: string;
  sessionId?: string;
  userId: string;
  startedAt: string;
  reason: 'slow' | 'error' | 'dislike' | 'many_rounds';
  totalMs?: number;
  rounds?: number;
  comment?: string;
}

// Public response when performance telemetry is available.
export interface AvailablePerformanceResponse {
  ok: true;
  available: true;
  range: PerformanceRange;
  from: string;
  to: string;
  current: PerformanceTotals;
  previous: PerformanceTotals;
  daily: PerformanceDay[];
  failingActions: Array<{ actionName: string; failures: number; attempts: number }>;
  errorReasons: Array<{ errorCode: string; count: number }>;
  reviewTurns: ReviewTurn[];
  recentDislikeComments: Array<{ userId: string; comment: string; at: string }>;
  allEnvironments: boolean;
}

// Exact union returned by the endpoint for configured and unconfigured Langfuse.
export type PerformanceResponse =
  { ok: true; available: false; reason: 'not_configured' } | AvailablePerformanceResponse;

// Dependencies used to fetch and build a performance summary.
export interface PerformanceBuildOptions {
  range: PerformanceRange;
  now: Date;
  environment?: string;
  query?: (from: Date, to: Date) => Promise<LangfusePerformanceData>;
}

// Severity order used to prioritize review turns.
const REVIEW_PRIORITY = { error: 0, dislike: 1, slow: 2, many_rounds: 3 } as const;

/** Returns the time window for a selected range, ending at the supplied instant. */
export function getPerformanceWindow(range: PerformanceRange, now: Date): PerformanceInterval {
  const to = new Date(now);
  const from = new Date(to);
  if (range === 'today') {
    from.setUTCHours(0, 0, 0, 0);
  } else {
    from.setTime(to.getTime() - rangeDays(range) * 86_400_000);
  }
  return { from, to };
}

/** Fetches both periods and assembles the public performance response. */
export async function buildPerformanceResponse(
  options: PerformanceBuildOptions,
): Promise<PerformanceResponse> {
  if (!options.query) return { ok: true, available: false, reason: 'not_configured' };
  const currentWindow = getPerformanceWindow(options.range, options.now);
  const duration = currentWindow.to.getTime() - currentWindow.from.getTime();
  const previousWindow = {
    from: new Date(currentWindow.from.getTime() - duration),
    to: new Date(currentWindow.from),
  };
  const [currentData, previousData] = await Promise.all([
    options.query(currentWindow.from, currentWindow.to),
    options.query(previousWindow.from, previousWindow.to),
  ]);
  const current = aggregate(currentData, options.now, currentWindow);
  const previous = aggregate(previousData, options.now, previousWindow);
  return {
    ok: true,
    available: true,
    range: options.range,
    from: currentWindow.from.toISOString(),
    to: currentWindow.to.toISOString(),
    current,
    previous,
    daily: buildDaily(currentData, currentWindow),
    failingActions: getFailingActions(currentData.observations),
    errorReasons: getErrorReasons(currentData.observations, options.now),
    reviewTurns: getReviewTurns(currentData.observations, currentData.scores, options.now),
    recentDislikeComments: getRecentComments(currentData.scores, currentData.observations),
    allEnvironments: options.environment === undefined,
  };
}

function aggregate(
  data: LangfusePerformanceData,
  now: Date,
  interval: PerformanceInterval,
): PerformanceTotals {
  const turns = data.observations.filter((item) => item.name === 'agent-turn');
  const generations = data.observations.filter((item) => item.name?.startsWith('chat '));
  const scores = feedbackScores(data.scores, interval);
  const failedChanges = getWriteCounts(data.observations);
  const inputTokens = sumUsage(generations, ['input', 'input_tokens']);
  const cachedInputTokens = sumUsage(generations, ['input_cached_tokens', 'cachedInputTokens']);
  return {
    turns: metricNumber(data.metrics, 'turns', 'count_count') ?? turns.length,
    waitTimeP95Ms:
      metricDuration(data.metrics, 'waitTimeP95Ms', 'p95_latency') ??
      percentile(
        data.observations.filter((item) => item.name === 'turn:first-text').map(durationMs),
      ),
    totalTimeP95Ms:
      metricDuration(data.metrics, 'totalTimeP95Ms', 'p95_latency') ??
      percentile(turns.map((item) => durationMs(item))),
    unansweredTurns: getErrorReasons(data.observations, now).reduce(
      (sum, item) => sum + item.count,
      0,
    ),
    writeAttempts: failedChanges.attempts,
    writeFailures: failedChanges.failures,
    feedbackCount: metricNumber(data.metrics, 'feedbackCount', 'count_count') ?? scores.length,
    dislikeCount:
      metricNumber(data.metrics, 'dislikeCount', 'count_count') ??
      scores.filter((item) => item.value === -1).length,
    dictationSessions: data.observations.filter((item) => item.name === 'dictation-session').length,
    dictationPartialP95Ms:
      metricDuration(data.metrics, 'dictationPartialP95Ms', 'p95_latency') ??
      percentile(
        data.observations.filter((item) => item.name === 'dictation:partial').map(durationMs),
      ),
    inputTokens: metricNumber(data.metrics, 'inputTokens', 'sum_inputTokens') ?? inputTokens,
    cachedInputTokens,
    totalCost: metricNumber(data.metrics, 'totalCost', 'sum_totalCost') ?? sumCost(generations),
    modelShare: getModelShare(generations),
    avgRounds:
      turns.length === 0
        ? 0
        : turns.reduce((total, item) => total + metadataNumber(item, 'rounds'), 0) / turns.length,
  };
}

function buildDaily(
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
    const generations = rows.filter((item) => item.name?.startsWith('chat '));
    const dayScores = data.scores.filter(
      (item) => item.timestamp?.startsWith(day) && item.name === 'user-feedback',
    );
    days.push({
      day,
      waitTimeP95Ms:
        metricDailyDuration(data.metrics, 'waitTimeP95Ms', day, 'p95_latency') ??
        percentile(rows.filter((item) => item.name === 'turn:first-text').map(durationMs)),
      totalTimeP95Ms:
        metricDailyDuration(data.metrics, 'totalTimeP95Ms', day, 'p95_latency') ??
        percentile(turns.map(durationMs)),
      unansweredTurns: getErrorReasons(rows, interval.to).reduce(
        (sum, item) => sum + item.count,
        0,
      ),
      turns: turns.length,
      totalCost:
        metricDailyNumber(data.metrics, 'totalCost', day, 'sum_totalCost') ?? sumCost(generations),
      cachedInputTokens: sumUsage(generations, ['input_cached_tokens', 'cachedInputTokens']),
      inputTokens:
        metricDailyNumber(data.metrics, 'inputTokens', day, 'sum_inputTokens') ??
        sumUsage(generations, ['input', 'input_tokens']),
      dislikeCount:
        metricDailyNumber(data.metrics, 'dislikeCount', day, 'count_count') ??
        dayScores.filter((item) => item.value === -1).length,
      feedbackCount:
        metricDailyNumber(data.metrics, 'feedbackCount', day, 'count_count') ?? dayScores.length,
      dictationPartialP95Ms:
        metricDailyDuration(data.metrics, 'dictationPartialP95Ms', day, 'p95_latency') ??
        percentile(rows.filter((item) => item.name === 'dictation:partial').map(durationMs)),
    });
  }
  return days;
}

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
    failures: writes.filter((item) => isFailure(item)).length + failedConfirmations.length,
  };
}

function getFailingActions(observations: LangfuseObservation[]) {
  const actions = new Map<string, { actionName: string; failures: number; attempts: number }>();
  for (const item of observations) {
    if (!item.name?.startsWith('tool:') || item.metadata?.effect !== 'write') continue;
    const actionName = stringValue(item.metadata.actionName) ?? item.name.slice('tool:'.length);
    const current = actions.get(actionName) ?? { actionName, failures: 0, attempts: 0 };
    current.attempts += 1;
    if (isFailure(item)) current.failures += 1;
    actions.set(actionName, current);
  }
  const writeActionsByCallId = new Map<string, string>(
    observations
      .filter((item) => item.name?.startsWith('tool:') && item.metadata?.effect === 'write')
      .flatMap((item) => {
        const toolCallId = stringValue(item.metadata?.toolCallId);
        if (!toolCallId) return [];
        return [
          [toolCallId, stringValue(item.metadata?.actionName) ?? item.name!.slice('tool:'.length)],
        ];
      }),
  );
  for (const item of observations) {
    if (!item.name?.startsWith('confirmation:') || item.metadata?.outcome !== 'failed') continue;
    const toolCallId = stringValue(item.metadata?.toolCallId);
    if (!toolCallId) continue;
    const actionName = writeActionsByCallId.get(toolCallId);
    if (actionName === undefined) continue;
    actions.get(actionName)!.failures += 1;
  }
  return [...actions.values()]
    .filter((item) => item.failures > 0)
    .sort((a, b) => b.failures - a.failures);
}

function getErrorReasons(observations: LangfuseObservation[], now: Date) {
  const counts = new Map<string, number>();
  for (const item of observations) {
    if (item.name !== 'agent-turn') continue;
    const errorCode = stringValue(item.metadata?.errorCode);
    const isOpenTooLong =
      item.metadata?.closed !== true && isOlderThan(item.startTime, now, 300_000);
    const reason =
      errorCode ??
      (item.level === 'ERROR' || item.metadata?.aborted === true
        ? 'provider_error'
        : isOpenTooLong
          ? 'not_closed'
          : undefined);
    if (reason) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts].map(([errorCode, count]) => ({ errorCode, count }));
}

function getReviewTurns(
  observations: LangfuseObservation[],
  scores: LangfuseScore[],
  now: Date,
): ReviewTurn[] {
  const negatives = feedbackScores(scores).filter((item) => item.value === -1);
  return observations
    .filter((item) => item.name === 'agent-turn' && item.traceId)
    .map((item): ReviewTurn | undefined => {
      const totalMs = metadataNumber(item, 'totalMs') || durationMs(item);
      const rounds = metadataNumber(item, 'rounds');
      const dislike = negatives.find((score) => score.traceId === item.traceId);
      const hasError =
        item.level === 'ERROR' ||
        item.metadata?.aborted === true ||
        Boolean(item.metadata?.errorCode) ||
        (item.metadata?.closed !== true && isOlderThan(item.startTime, now, 300_000));
      const reason = hasError
        ? 'error'
        : dislike
          ? 'dislike'
          : totalMs > 10_000
            ? 'slow'
            : rounds >= 3
              ? 'many_rounds'
              : undefined;
      if (!reason) return undefined;
      return {
        turnId: item.traceId!,
        ...(item.sessionId ? { sessionId: item.sessionId } : {}),
        userId: item.userId ?? '',
        startedAt: item.startTime ?? '',
        reason,
        ...(totalMs > 0 ? { totalMs } : {}),
        ...(rounds > 0 ? { rounds } : {}),
        ...(dislike?.comment ? { comment: dislike.comment } : {}),
      };
    })
    .filter((item): item is ReviewTurn => item !== undefined)
    .sort(
      (a, b) =>
        REVIEW_PRIORITY[a.reason] - REVIEW_PRIORITY[b.reason] ||
        b.startedAt.localeCompare(a.startedAt),
    )
    .slice(0, 10);
}

function getRecentComments(scores: LangfuseScore[], observations: LangfuseObservation[]) {
  const userIds = new Map<string, string>();
  for (const item of observations) {
    if (item.traceId === undefined) continue;
    if (item.userId === undefined) continue;
    userIds.set(item.traceId, item.userId);
  }
  const comments = feedbackScores(scores)
    .filter(
      (item) => item.value === -1 && typeof item.comment === 'string' && item.comment.length > 0,
    )
    .sort(compareScoreTimestamps)
    .slice(0, 10);
  const result: Array<{ userId: string; comment: string; at: string }> = [];
  for (const item of comments) {
    let userId = item.userId;
    if (userId === undefined && item.traceId !== undefined) userId = userIds.get(item.traceId);
    if (userId === undefined) continue;
    result.push({ userId, comment: item.comment!, at: item.timestamp ?? '' });
  }
  return result;
}

function compareScoreTimestamps(a: LangfuseScore, b: LangfuseScore): number {
  const aTimestamp = a.timestamp ?? '';
  const bTimestamp = b.timestamp ?? '';
  return bTimestamp.localeCompare(aTimestamp);
}

function feedbackScores(scores: LangfuseScore[], interval?: PerformanceInterval): LangfuseScore[] {
  return scores.filter(
    (item) =>
      item.name === 'user-feedback' &&
      typeof item.value === 'number' &&
      (!interval ||
        (item.timestamp !== undefined &&
          item.timestamp >= interval.from.toISOString() &&
          item.timestamp <= interval.to.toISOString())),
  );
}

function percentile(values: number[]): number {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!;
}

function rangeDays(range: PerformanceRange): number {
  return range === '7d' ? 7 : range === '30d' ? 30 : 90;
}

function metricNumber(
  metrics: Record<string, unknown>,
  name: string,
  field: string,
): number | undefined {
  const rows = metrics[name];
  if (!Array.isArray(rows) || rows.length === 0 || !isRecord(rows[0])) return undefined;
  return numberValue(rows[0][field]);
}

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

function metricDuration(
  metrics: Record<string, unknown>,
  name: string,
  field: string,
): number | undefined {
  const value = metricNumber(metrics, name, field);
  return value === undefined ? undefined : value * 1000;
}

function metricDailyDuration(
  metrics: Record<string, unknown>,
  name: string,
  day: string,
  field: string,
): number | undefined {
  const value = metricDailyNumber(metrics, name, day, field);
  return value === undefined ? undefined : value * 1000;
}

function sumUsage(observations: LangfuseObservation[], keys: string[]): number {
  return observations.reduce(
    (total, item) =>
      total + keys.reduce((value, key) => value + (numberValue(item.usageDetails?.[key]) ?? 0), 0),
    0,
  );
}

function sumCost(observations: LangfuseObservation[]): number {
  return observations.reduce((total, item) => total + (numberValue(item.totalCost) ?? 0), 0);
}

function getModelShare(observations: LangfuseObservation[]) {
  const counts = new Map<string, number>();
  for (const item of observations)
    if (item.model) counts.set(item.model, (counts.get(item.model) ?? 0) + 1);
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  return [...counts].map(([model, count]) => ({ model, count, share: count / total }));
}

function durationMs(item: LangfuseObservation): number {
  if (!item.startTime || !item.endTime) return 0;
  return Math.max(0, new Date(item.endTime).getTime() - new Date(item.startTime).getTime());
}

function metadataNumber(item: LangfuseObservation, key: string): number {
  return numberValue(item.metadata?.[key]) ?? 0;
}

function isFailure(item: LangfuseObservation): boolean {
  return (
    item.level === 'ERROR' ||
    item.metadata?.outcome === 'failed' ||
    item.metadata?.outcome === 'not_allowed'
  );
}

function isOlderThan(timestamp: string | undefined, now: Date, durationMs: number): boolean {
  if (!timestamp) return false;
  const parsed = new Date(timestamp).getTime();
  return Number.isFinite(parsed) && parsed <= now.getTime() - durationMs;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
