import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

import type { GatewayErrorResponse } from './contract';

/**
 * Builds the gateway Hono application with standardized JSON error handling
 * and a versioned `/v1` router group ready for endpoint modules.
 */
export function createGatewayApp(): Hono {
  const app = new Hono();
  const v1 = new Hono();

  app.route('/v1', v1);

  app.notFound((c) => {
    const body: GatewayErrorResponse = {
      ok: false,
      code: 'INVALID_REQUEST',
      message: 'Route not found',
    };
    return c.json(body, 404);
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException && err.status >= 400 && err.status < 500) {
      const body: GatewayErrorResponse = {
        ok: false,
        code: 'INVALID_REQUEST',
        message: 'Invalid request',
      };
      return c.json(body, err.status);
    }

    const body: GatewayErrorResponse = {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Internal gateway error',
    };
    return c.json(body, 500);
  });

  return app;
}
