import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { gatewayErrorSchema } from '../contract';
import { createBearerAuthMiddleware, extractBearerToken, isValidBearerToken } from './bearer';

const EXPECTED_TOKEN = 'gateway-secret-token-0123456789abcdef';

describe('auth/bearer', () => {
  describe('extractBearerToken', () => {
    it('extracts a valid bearer token', () => {
      expect(extractBearerToken(`Bearer ${EXPECTED_TOKEN}`)).toBe(EXPECTED_TOKEN);
    });

    it('returns null for missing, malformed, or whitespace-containing headers', () => {
      for (const invalidHeader of [
        undefined,
        '',
        'Bearer',
        'Bearer ',
        'Bearer   ',
        `bearer ${EXPECTED_TOKEN}`,
        `BEARER ${EXPECTED_TOKEN}`,
        `Basic ${EXPECTED_TOKEN}`,
        ` Bearer ${EXPECTED_TOKEN}`,
        `Bearer  ${EXPECTED_TOKEN}`,
        `Bearer ${EXPECTED_TOKEN} `,
        `Bearer token with spaces`,
        `Bearer token\twith-tab`,
        `Bearer token\nwith-newline`,
      ]) {
        expect(extractBearerToken(invalidHeader)).toBeNull();
      }
    });
  });

  describe('isValidBearerToken', () => {
    it('returns true only for an exact matching bearer token', () => {
      expect(isValidBearerToken(`Bearer ${EXPECTED_TOKEN}`, EXPECTED_TOKEN)).toBe(true);
    });

    it('returns false for missing headers, wrong tokens of same or different lengths, or empty expected token', () => {
      expect(isValidBearerToken(undefined, EXPECTED_TOKEN)).toBe(false);
      expect(isValidBearerToken('Bearer short', EXPECTED_TOKEN)).toBe(false);
      expect(
        isValidBearerToken(`Bearer ${'x'.repeat(EXPECTED_TOKEN.length)}`, EXPECTED_TOKEN),
      ).toBe(false);
      expect(isValidBearerToken(`Bearer ${EXPECTED_TOKEN}extra`, EXPECTED_TOKEN)).toBe(false);
      expect(isValidBearerToken(`Bearer ${EXPECTED_TOKEN}`, '')).toBe(false);
    });
  });

  describe('createBearerAuthMiddleware', () => {
    const buildApp = () => {
      const app = new Hono();
      app.use('/protected/*', createBearerAuthMiddleware(EXPECTED_TOKEN));
      app.get('/protected/ping', (c) => c.json({ ok: true }));
      return app;
    };

    it('allows requests with a valid Authorization Bearer header', async () => {
      const app = buildApp();
      const response = await app.request('/protected/ping', {
        headers: {
          Authorization: `Bearer ${EXPECTED_TOKEN}`,
        },
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    });

    it('returns 401 UNAUTHORIZED JSON when Authorization header is missing or invalid without leaking token', async () => {
      const app = buildApp();

      for (const headers of [
        undefined,
        { Authorization: 'Bearer wrong-secret-token' },
        { Authorization: `bearer ${EXPECTED_TOKEN}` },
        { Authorization: `Bearer  ${EXPECTED_TOKEN}` },
        { Authorization: `Bearer ${EXPECTED_TOKEN} extra` },
      ]) {
        const response = await app.request('/protected/ping', { headers });
        expect(response.status).toBe(401);
        expect(response.headers.get('content-type')).toContain('application/json');

        const body = await response.json();
        expect(gatewayErrorSchema.parse(body)).toEqual({
          ok: false,
          code: 'UNAUTHORIZED',
          message: 'Unauthorized',
        });
        expect(JSON.stringify(body)).not.toContain(EXPECTED_TOKEN);
        expect(JSON.stringify(body)).not.toContain('wrong-secret-token');
      }
    });
  });
});
