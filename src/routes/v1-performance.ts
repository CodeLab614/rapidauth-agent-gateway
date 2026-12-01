import { Hono } from 'hono';

import { createBearerAuthMiddleware } from '../auth/bearer';
import type { GatewayErrorResponse } from '../contract';
import { createLangfuseQueryClient, type LangfuseQueryOptions } from '../telemetry/langfuse-query';
import {
  buildPerformanceResponse,
  PERFORMANCE_RANGES,
  type PerformanceRange,
  type PerformanceResponse,
} from '../telemetry/performance';
import { createPerformanceCache } from '../telemetry/performance-cache';

// Dependencies required by the performance summary endpoint.
export interface PerformanceRouterOptions {
  gatewayToken: string;
  langfuse?: Omit<LangfuseQueryOptions, 'fetchFn'>;
  fetchFn?: typeof fetch;
  now?: () => Date;
}

/** Creates the authenticated performance route and its per-range response cache. */
export function createPerformanceRouter(options: PerformanceRouterOptions): Hono {
  const router = new Hono();
  const auth = createBearerAuthMiddleware(options.gatewayToken);
  const cache = createPerformanceCache<PerformanceResponse>(() =>
    (options.now ?? (() => new Date()))().getTime(),
  );
  const langfuse = isConfigured(options.langfuse)
    ? createLangfuseQueryClient({ ...options.langfuse, fetchFn: options.fetchFn })
    : undefined;

  router.get('/', auth, async (c) => {
    const requestedRange = c.req.query('range') ?? '7d';
    if (!isPerformanceRange(requestedRange)) return invalidRange(c);
    try {
      const response = await cache.get(requestedRange, async () => {
        const now = (options.now ?? (() => new Date()))();
        return buildPerformanceResponse({
          range: requestedRange,
          now,
          environment: options.langfuse?.environment,
          ...(langfuse ? { query: async (from, to) => langfuse.read({ from, to }) } : {}),
        });
      });
      return c.json(response, 200);
    } catch {
      const body: GatewayErrorResponse = {
        ok: false,
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Performance data is unavailable',
      };
      return c.json(body, 503);
    }
  });

  return router;
}

// Confirms the optional Langfuse client has its full credential set.
function isConfigured(
  options: Omit<LangfuseQueryOptions, 'fetchFn'> | undefined,
): options is Omit<LangfuseQueryOptions, 'fetchFn'> {
  return Boolean(options?.baseUrl && options.publicKey && options.secretKey);
}

// Narrows the supported URL range enum.
function isPerformanceRange(value: string): value is PerformanceRange {
  return (PERFORMANCE_RANGES as readonly string[]).includes(value);
}

// Responds with a stable closed-schema error for unknown ranges.
function invalidRange(c: { json: (body: GatewayErrorResponse, status: 400) => Response }) {
  const body: GatewayErrorResponse = {
    ok: false,
    code: 'INVALID_REQUEST',
    message: 'Invalid performance range',
  };
  return c.json(body, 400);
}
