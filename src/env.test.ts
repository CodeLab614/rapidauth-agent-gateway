import { describe, expect, it } from 'vitest';

import { DEFAULT_GATEWAY_PORT, normalizePem, parseGatewayEnv } from './env';

const VALID_TOKEN = 'gateway-token-0123456789abcdef';
const VALID_PEM_ESCAPED =
  '-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\\n-----END PRIVATE KEY-----';
const VALID_PEM_MULTILINE =
  '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\n-----END PRIVATE KEY-----';

describe('normalizePem', () => {
  it('converts literal escaped newlines and trims whitespace', () => {
    expect(normalizePem(`  ${VALID_PEM_ESCAPED}  `)).toBe(VALID_PEM_MULTILINE);
  });

  it('converts escaped and raw CRLF line endings to LF', () => {
    const withEscapedCrlf = '-----BEGIN PRIVATE KEY-----\\r\\nLINE1\\r\\n-----END PRIVATE KEY-----';
    const withRawCrlf = '-----BEGIN PRIVATE KEY-----\r\nLINE1\r\n-----END PRIVATE KEY-----\r\n';
    const expected = '-----BEGIN PRIVATE KEY-----\nLINE1\n-----END PRIVATE KEY-----';

    expect(normalizePem(withEscapedCrlf)).toBe(expected);
    expect(normalizePem(withRawCrlf)).toBe(expected);
  });
});

describe('parseGatewayEnv', () => {
  it('parses valid environment variables and applies default port', () => {
    const parsed = parseGatewayEnv({
      AGENT_GATEWAY_TOKEN: `  ${VALID_TOKEN}  `,
      AGENT_KEYS_PRIVATE_KEY: VALID_PEM_ESCAPED,
    });

    expect(parsed).toEqual({
      port: DEFAULT_GATEWAY_PORT,
      gatewayToken: VALID_TOKEN,
      privateKeyPem: VALID_PEM_MULTILINE,
    });
  });

  it('accepts an explicit PORT and falls back to default when PORT is blank', () => {
    const explicit = parseGatewayEnv({
      PORT: ' 8080 ',
      AGENT_GATEWAY_TOKEN: VALID_TOKEN,
      AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
    });
    expect(explicit.port).toBe(8080);

    const blankPort = parseGatewayEnv({
      PORT: '   ',
      AGENT_GATEWAY_TOKEN: VALID_TOKEN,
      AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
    });
    expect(blankPort.port).toBe(DEFAULT_GATEWAY_PORT);
  });

  it('rejects invalid PORT values', () => {
    for (const invalidPort of ['0', '-1', '65536', '4100.5', '4100abc', 'abc']) {
      expect(() =>
        parseGatewayEnv({
          PORT: invalidPort,
          AGENT_GATEWAY_TOKEN: VALID_TOKEN,
          AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
        }),
      ).toThrow(/PORT must be an integer between 1 and 65535/);
    }
  });

  it('rejects missing or short AGENT_GATEWAY_TOKEN without echoing the secret', () => {
    expect(() =>
      parseGatewayEnv({
        AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
      }),
    ).toThrow(/AGENT_GATEWAY_TOKEN is required/);

    const shortSecret = 'short-secret';
    let thrownMessage = '';
    try {
      parseGatewayEnv({
        AGENT_GATEWAY_TOKEN: `  ${shortSecret}  `,
        AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
      });
    } catch (error) {
      thrownMessage = error instanceof Error ? error.message : '';
    }

    expect(thrownMessage).toContain('AGENT_GATEWAY_TOKEN must be at least 16 characters');
    expect(thrownMessage).not.toContain(shortSecret);
  });

  it('rejects missing or malformed AGENT_KEYS_PRIVATE_KEY without echoing the key', () => {
    expect(() =>
      parseGatewayEnv({
        AGENT_GATEWAY_TOKEN: VALID_TOKEN,
      }),
    ).toThrow(/AGENT_KEYS_PRIVATE_KEY is required/);

    const badKey = '-----BEGIN PUBLIC KEY-----\nnot-a-private-key\n-----END PUBLIC KEY-----';
    let thrownMessage = '';
    try {
      parseGatewayEnv({
        AGENT_GATEWAY_TOKEN: VALID_TOKEN,
        AGENT_KEYS_PRIVATE_KEY: badKey,
      });
    } catch (error) {
      thrownMessage = error instanceof Error ? error.message : '';
    }

    expect(thrownMessage).toContain('AGENT_KEYS_PRIVATE_KEY must be a PEM-encoded private key');
    expect(thrownMessage).not.toContain('not-a-private-key');
  });
});
