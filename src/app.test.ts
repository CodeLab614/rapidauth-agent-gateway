import { HTTPException } from 'hono/http-exception';
import { describe, expect, it } from 'vitest';

import { createGatewayApp } from './app';
import { gatewayErrorSchema } from './contract';

describe('createGatewayApp', () => {
  it('returns a structured 404 JSON error for unknown routes', async () => {
    const app = createGatewayApp();

    const response = await app.request('/v1/unknown');
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');

    const body = await response.json();
    expect(gatewayErrorSchema.parse(body)).toEqual({
      ok: false,
      code: 'INVALID_REQUEST',
      message: 'Route not found',
    });
  });

  it('maps 4xx HTTPException errors to INVALID_REQUEST without leaking error details', async () => {
    const app = createGatewayApp();
    app.get('/__test-client-error', () => {
      throw new HTTPException(400, { message: 'leaked-secret-value' });
    });

    const response = await app.request('/__test-client-error');
    expect(response.status).toBe(400);

    const body = await response.json();
    expect(gatewayErrorSchema.parse(body)).toEqual({
      ok: false,
      code: 'INVALID_REQUEST',
      message: 'Invalid request',
    });
    expect(JSON.stringify(body)).not.toContain('leaked-secret-value');
  });

  it('maps 5xx HTTPException and unexpected errors to PROVIDER_UNAVAILABLE without leaking stack traces', async () => {
    const app = createGatewayApp();
    app.get('/__test-server-http-error', () => {
      throw new HTTPException(502, { message: 'upstream-secret-leak' });
    });
    app.get('/__test-unexpected-error', () => {
      throw new Error('decrypted-key-sk-live-secret');
    });

    const httpErrResponse = await app.request('/__test-server-http-error');
    expect(httpErrResponse.status).toBe(500);
    const httpErrBody = await httpErrResponse.json();
    expect(gatewayErrorSchema.parse(httpErrBody)).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Internal gateway error',
    });
    expect(JSON.stringify(httpErrBody)).not.toContain('upstream-secret-leak');

    const unexpectedResponse = await app.request('/__test-unexpected-error');
    expect(unexpectedResponse.status).toBe(500);
    const unexpectedBody = await unexpectedResponse.json();
    expect(gatewayErrorSchema.parse(unexpectedBody)).toEqual({
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Internal gateway error',
    });
    expect(JSON.stringify(unexpectedBody)).not.toContain('decrypted-key-sk-live-secret');
  });
});
