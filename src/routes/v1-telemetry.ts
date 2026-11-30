import { Hono } from 'hono';
import type { Context } from 'hono';

import { createBearerAuthMiddleware } from '../auth/bearer';
import type { GatewayErrorResponse } from '../contract';
import { telemetryEventsRequestSchema, telemetryScoreRequestSchema } from '../telemetry/contract';
import type { TelemetryService } from '../telemetry/telemetry';

/**
 * Builds authenticated telemetry event and score routes that acknowledge
 * valid requests even when the Langfuse service is disabled.
 */
export function createTelemetryRouter(gatewayToken: string, telemetry?: TelemetryService): Hono {
  const router = new Hono();
  const auth = createBearerAuthMiddleware(gatewayToken);

  router.post('/events', auth, async (c) => {
    const rawBody = await readJson(c);
    if (!rawBody.ok) return invalidRequest(c);
    const parsed = telemetryEventsRequestSchema.safeParse(rawBody.value);
    if (!parsed.success) return invalidRequest(c);
    if (telemetry?.enabled) telemetry.recordEvents(parsed.data);
    return c.json({ ok: true }, 202);
  });

  router.post('/scores', auth, async (c) => {
    const rawBody = await readJson(c);
    if (!rawBody.ok) return invalidRequest(c);
    const parsed = telemetryScoreRequestSchema.safeParse(rawBody.value);
    if (!parsed.success) return invalidRequest(c);
    if (telemetry?.enabled) telemetry.recordScore(parsed.data);
    return c.json({ ok: true }, 202);
  });

  return router;
}

// Reads JSON without exposing parser details to callers.
async function readJson(c: Context): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

// Returns the standard closed-schema error for invalid telemetry payloads.
function invalidRequest(c: Context) {
  const body: GatewayErrorResponse = {
    ok: false,
    code: 'INVALID_REQUEST',
    message: 'Invalid request payload',
  };
  return c.json(body, 400);
}
