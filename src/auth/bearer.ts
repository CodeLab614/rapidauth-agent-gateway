import { createHash, timingSafeEqual } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';

import type { GatewayErrorResponse } from '../contract';

// Exact scheme prefix required by the HTTP Bearer authorization header.
const BEARER_PREFIX = 'Bearer ';

// Matches any whitespace character inside or around the extracted token.
const WHITESPACE_PATTERN = /\s/;

/**
 * Extracts the bearer token from an Authorization header value, requiring the
 * exact `Bearer <token>` format with a non-empty token and no surrounding or
 * internal whitespace.
 */
export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (authorizationHeader === undefined || !authorizationHeader.startsWith(BEARER_PREFIX)) {
    return null;
  }

  const token = authorizationHeader.slice(BEARER_PREFIX.length);
  if (token.length === 0 || WHITESPACE_PATTERN.test(token)) {
    return null;
  }

  return token;
}

/**
 * Computes a fixed 32-byte SHA-256 digest of a UTF-8 token string so constant-time
 * equality never leaks token length or throws on length mismatch.
 */
function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Verifies an Authorization header against the expected gateway bearer token
 * using a constant-time comparison over SHA-256 digests.
 */
export function isValidBearerToken(
  authorizationHeader: string | undefined,
  expectedToken: string,
): boolean {
  const provided = extractBearerToken(authorizationHeader);
  if (provided === null || expectedToken.length === 0) {
    return false;
  }

  return timingSafeEqual(sha256Digest(provided), sha256Digest(expectedToken));
}

/**
 * Creates a Hono middleware that enforces constant-time Bearer token authentication
 * and responds with a standardized `401 UNAUTHORIZED` JSON error when invalid.
 */
export function createBearerAuthMiddleware(expectedToken: string): MiddlewareHandler {
  return async (c, next) => {
    const authorizationHeader = c.req.header('authorization');

    if (!isValidBearerToken(authorizationHeader, expectedToken)) {
      const body: GatewayErrorResponse = {
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      };
      return c.json(body, 401);
    }

    await next();
  };
}
