// Query interval passed to Langfuse in UTC.
export interface PerformanceInterval {
  from: Date;
  to: Date;
}

// Raw Langfuse observation fields requested for performance aggregation.
export interface LangfuseObservation {
  id?: string;
  traceId?: string;
  name?: string;
  userId?: string;
  sessionId?: string;
  startTime?: string;
  endTime?: string;
  level?: string;
  statusMessage?: string;
  model?: string;
  usageDetails?: Record<string, unknown>;
  totalCost?: number;
  metadata?: Record<string, unknown>;
}

// Individual Langfuse score fields used for feedback summaries.
export interface LangfuseScore {
  id?: string;
  traceId?: string;
  name?: string;
  value?: number;
  comment?: string;
  timestamp?: string;
  userId?: string;
  environment?: string;
  subject?: { kind?: string; id?: string; traceId?: string };
}

// Data read from the three supported Langfuse public APIs.
export interface LangfusePerformanceData {
  observations: LangfuseObservation[];
  scores: LangfuseScore[];
  metrics: Record<string, unknown>;
}

// Langfuse metric request descriptor.
interface MetricSpec {
  key: string;
  measure: string;
  aggregation: 'avg' | 'count' | 'p95' | 'sum';
  view?: 'observations' | 'scores-numeric';
  filter: { column: string; operator: string; value: string | number; type: string };
  extraFilter?: { column: string; operator: string; value: string | number; type: string };
}

// Settings required by the direct, read-only Langfuse client.
export interface LangfuseQueryOptions {
  baseUrl: string;
  publicKey: string;
  secretKey: string;
  environment?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

// Read-only operations used by the performance endpoint.
export interface LangfuseQueryClient {
  read(interval: PerformanceInterval): Promise<LangfusePerformanceData>;
}

// Metrics selected for summary cards and daily chart series.
const METRICS: MetricSpec[] = [
  { key: 'turns', measure: 'count', aggregation: 'count', filter: filter('name', 'agent-turn') },
  {
    key: 'totalTimeP95Ms',
    measure: 'latency',
    aggregation: 'p95',
    filter: filter('name', 'agent-turn'),
  },
  {
    key: 'waitTimeP95Ms',
    measure: 'latency',
    aggregation: 'p95',
    filter: filter('name', 'turn:first-text'),
  },
  {
    key: 'dictationPartialP95Ms',
    measure: 'latency',
    aggregation: 'p95',
    filter: filter('name', 'dictation:partial'),
  },
  {
    key: 'totalCost',
    measure: 'totalCost',
    aggregation: 'sum',
    filter: filter('type', 'GENERATION'),
  },
  {
    key: 'inputTokens',
    measure: 'inputTokens',
    aggregation: 'sum',
    filter: filter('type', 'GENERATION'),
  },
  {
    key: 'feedbackCount',
    view: 'scores-numeric',
    measure: 'count',
    aggregation: 'count',
    filter: filter('name', 'user-feedback'),
  },
  {
    key: 'dislikeCount',
    view: 'scores-numeric',
    measure: 'count',
    aggregation: 'count',
    filter: filter('name', 'user-feedback'),
    extraFilter: numericFilter('value', -1),
  },
];

/** Creates a client that reads performance data with Langfuse v2 and v3 APIs. */
export function createLangfuseQueryClient(options: LangfuseQueryOptions): LangfuseQueryClient {
  const fetchFn = options.fetchFn ?? fetch;
  const authorization = `Basic ${Buffer.from(`${options.publicKey}:${options.secretKey}`).toString('base64')}`;

  return {
    async read(interval) {
      const metrics: Record<string, unknown> = {};
      await Promise.all(
        METRICS.map(async (spec) => {
          metrics[spec.key] = await readMetric(
            fetchFn,
            options,
            authorization,
            interval,
            spec,
            false,
          );
          metrics[`daily:${spec.key}`] = await readMetric(
            fetchFn,
            options,
            authorization,
            interval,
            spec,
            true,
          );
        }),
      );
      const [observations, scores] = await Promise.all([
        readObservations(fetchFn, options, authorization, interval),
        readScores(fetchFn, options, authorization, interval),
      ]);
      return { metrics, observations, scores };
    },
  };
}

// Builds a typed Langfuse string filter for a metric query.
function filter(column: string, value: string) {
  return { column, operator: '=', value, type: 'string' };
}

// Builds a typed numeric filter for numeric feedback scores.
function numericFilter(column: string, value: number) {
  return { column, operator: '=', value, type: 'number' };
}

// Reads one aggregate metric, optionally split into daily buckets.
async function readMetric(
  fetchFn: typeof fetch,
  options: LangfuseQueryOptions,
  authorization: string,
  interval: PerformanceInterval,
  spec: MetricSpec,
  daily: boolean,
): Promise<unknown> {
  const query = {
    view: spec.view ?? 'observations',
    fromTimestamp: interval.from.toISOString(),
    toTimestamp: interval.to.toISOString(),
    metrics: [{ measure: spec.measure, aggregation: spec.aggregation }],
    ...(daily ? { timeDimension: { granularity: 'day' } } : {}),
    filters: [
      spec.filter,
      ...(spec.extraFilter ? [spec.extraFilter] : []),
      ...environmentFilter(options.environment),
    ],
  };
  const url = new URL('/api/public/v2/metrics', options.baseUrl);
  url.searchParams.set('query', JSON.stringify(query));
  const payload = await getJson(fetchFn, url, authorization, options.timeoutMs);
  return isRecord(payload) ? payload.data : undefined;
}

// Reads bounded observation rows for turn reviews and action failures.
async function readObservations(
  fetchFn: typeof fetch,
  options: LangfuseQueryOptions,
  authorization: string,
  interval: PerformanceInterval,
): Promise<LangfuseObservation[]> {
  const url = new URL('/api/public/v2/observations', options.baseUrl);
  url.searchParams.set('fields', 'core,basic,time,usage,model,metadata');
  url.searchParams.set('fromStartTime', interval.from.toISOString());
  url.searchParams.set('toStartTime', interval.to.toISOString());
  url.searchParams.set('limit', '100');
  if (options.environment) url.searchParams.set('environment', options.environment);
  const payload = await getJson(fetchFn, url, authorization, options.timeoutMs);
  return isRecord(payload) && Array.isArray(payload.data)
    ? (payload.data.filter(isRecord) as LangfuseObservation[])
    : [];
}

// Reads a bounded score page for explicit user feedback.
async function readScores(
  fetchFn: typeof fetch,
  options: LangfuseQueryOptions,
  authorization: string,
  interval: PerformanceInterval,
): Promise<LangfuseScore[]> {
  const url = new URL('/api/public/v3/scores', options.baseUrl);
  url.searchParams.set('name', 'user-feedback');
  url.searchParams.set('fields', 'details,subject');
  url.searchParams.set('fromTimestamp', interval.from.toISOString());
  url.searchParams.set('toTimestamp', interval.to.toISOString());
  url.searchParams.set('limit', '100');
  if (options.environment) url.searchParams.set('environment', options.environment);
  const payload = await getJson(fetchFn, url, authorization, options.timeoutMs);
  return isRecord(payload) && Array.isArray(payload.data)
    ? payload.data.filter(isRecord).map(normalizeScore)
    : [];
}

// Normalizes the v3 polymorphic subject into a trace ID when the score belongs to a trace.
function normalizeScore(value: Record<string, unknown>): LangfuseScore {
  const subject = isRecord(value.subject) ? value.subject : undefined;
  return {
    ...value,
    ...(subject?.kind === 'trace' && typeof subject.id === 'string' ? { traceId: subject.id } : {}),
    ...(subject?.kind === 'observation' && typeof subject.traceId === 'string'
      ? { traceId: subject.traceId }
      : {}),
  } as LangfuseScore;
}

// Applies the optional Langfuse environment filter to aggregate queries.
function environmentFilter(environment: string | undefined) {
  return environment ? [filter('environment', environment)] : [];
}

// Performs one authenticated JSON GET with a bounded timeout and safe errors.
async function getJson(
  fetchFn: typeof fetch,
  url: URL,
  authorization: string,
  timeoutMs = 5_000,
): Promise<unknown> {
  const response = await fetchFn(url, {
    method: 'GET',
    headers: { authorization, accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error('Langfuse request failed');
  return response.json() as Promise<unknown>;
}

// Narrows decoded JSON objects without trusting the remote payload shape.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
