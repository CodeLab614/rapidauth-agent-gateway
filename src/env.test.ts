import { describe, expect, it } from 'vitest';

import {
  DEFAULT_GATEWAY_PORT,
  DEFAULT_STT_CACHE_DIR,
  DEFAULT_STT_MAX_SESSIONS,
  DEFAULT_STT_ENGINE,
  DEFAULT_STT_GOOGLE_MODEL,
  DEFAULT_STT_MODEL,
  DEFAULT_STT_OPENAI_MODEL,
  normalizePem,
  parseGatewayEnv,
} from './env';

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
      sttEnabled: true,
      sttModel: DEFAULT_STT_MODEL,
      sttEngine: DEFAULT_STT_ENGINE,
      sttMaxSessions: DEFAULT_STT_MAX_SESSIONS,
      sttCacheDir: DEFAULT_STT_CACHE_DIR,
      sttWarmup: false,
      sttOpenaiModel: DEFAULT_STT_OPENAI_MODEL,
      sttGoogleModel: DEFAULT_STT_GOOGLE_MODEL,
      langfuseBaseUrl: undefined,
      langfusePublicKey: undefined,
      langfuseSecretKey: undefined,
      langfuseEnvironment: undefined,
      telemetryRecordContent: false,
    });
  });

  it('parses speech-to-text settings', () => {
    const parsed = parseGatewayEnv({
      AGENT_GATEWAY_TOKEN: VALID_TOKEN,
      AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
      AGENT_STT_ENABLED: ' FALSE ',
      AGENT_STT_MODEL: ' onnx-community/whisper-tiny ',
      AGENT_STT_CACHE_DIR: '/data/models',
      AGENT_STT_WARMUP: 'true',
      AGENT_STT_OPENAI_MODEL: 'whisper-1',
      AGENT_STT_GOOGLE_MODEL: 'gemini-2.5-pro',
      AGENT_STT_ENGINE: 'whisper',
      AGENT_STT_MAX_SESSIONS: '8',
    });

    expect(parsed).toMatchObject({
      sttEnabled: false,
      sttModel: 'onnx-community/whisper-tiny',
      sttCacheDir: '/data/models',
      sttWarmup: true,
      sttOpenaiModel: 'whisper-1',
      sttGoogleModel: 'gemini-2.5-pro',
      sttEngine: 'whisper',
      sttMaxSessions: 8,
    });
  });

  it('defaults to Parakeet and four live dictation sessions', () => {
    const parsed = parseGatewayEnv({
      AGENT_GATEWAY_TOKEN: VALID_TOKEN,
      AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
    });

    expect(parsed.sttEngine).toBe(DEFAULT_STT_ENGINE);
    expect(parsed.sttMaxSessions).toBe(DEFAULT_STT_MAX_SESSIONS);
  });

  it('rejects unsupported STT engines and invalid session limits', () => {
    for (const invalidEngine of ['whisper-small', 'PARAKEET']) {
      expect(() =>
        parseGatewayEnv({
          AGENT_GATEWAY_TOKEN: VALID_TOKEN,
          AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
          AGENT_STT_ENGINE: invalidEngine,
        }),
      ).toThrow(/Invalid option/);
    }

    for (const invalidLimit of ['0', '33', '1.5', '-1', 'many']) {
      expect(() =>
        parseGatewayEnv({
          AGENT_GATEWAY_TOKEN: VALID_TOKEN,
          AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
          AGENT_STT_MAX_SESSIONS: invalidLimit,
        }),
      ).toThrow(/AGENT_STT_MAX_SESSIONS/);
    }
  });

  it('falls back to speech-to-text defaults when settings are blank', () => {
    const parsed = parseGatewayEnv({
      AGENT_GATEWAY_TOKEN: VALID_TOKEN,
      AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
      AGENT_STT_ENABLED: '  ',
      AGENT_STT_MODEL: '  ',
      AGENT_STT_CACHE_DIR: '',
      AGENT_STT_WARMUP: '',
    });

    expect(parsed).toMatchObject({
      sttEnabled: true,
      sttModel: DEFAULT_STT_MODEL,
      sttCacheDir: DEFAULT_STT_CACHE_DIR,
      sttWarmup: false,
    });
  });

  it('rejects non-boolean speech-to-text flags', () => {
    expect(() =>
      parseGatewayEnv({
        AGENT_GATEWAY_TOKEN: VALID_TOKEN,
        AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
        AGENT_STT_ENABLED: 'yes',
      }),
    ).toThrow(/AGENT_STT_ENABLED must be "true" or "false"/);
    expect(() =>
      parseGatewayEnv({
        AGENT_GATEWAY_TOKEN: VALID_TOKEN,
        AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
        AGENT_STT_WARMUP: '1',
      }),
    ).toThrow(/AGENT_STT_WARMUP must be "true" or "false"/);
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

  it('parses complete Langfuse settings and defaults content recording off', () => {
    const parsed = parseGatewayEnv({
      AGENT_GATEWAY_TOKEN: VALID_TOKEN,
      AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
      LANGFUSE_BASE_URL: ' https://langfuse.example.test/ ',
      LANGFUSE_PUBLIC_KEY: 'public-key',
      LANGFUSE_SECRET_KEY: 'secret-key',
      LANGFUSE_ENVIRONMENT: ' production ',
    });

    expect(parsed).toMatchObject({
      langfuseBaseUrl: 'https://langfuse.example.test/',
      langfusePublicKey: 'public-key',
      langfuseSecretKey: 'secret-key',
      langfuseEnvironment: 'production',
      telemetryRecordContent: false,
    });
  });

  it('validates Langfuse URL and telemetry content flag', () => {
    for (const invalidUrl of ['localhost', 'not a url']) {
      expect(() =>
        parseGatewayEnv({
          AGENT_GATEWAY_TOKEN: VALID_TOKEN,
          AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
          LANGFUSE_BASE_URL: invalidUrl,
        }),
      ).toThrow(/LANGFUSE_BASE_URL/);
    }

    expect(() =>
      parseGatewayEnv({
        AGENT_GATEWAY_TOKEN: VALID_TOKEN,
        AGENT_KEYS_PRIVATE_KEY: VALID_PEM_MULTILINE,
        AGENT_TELEMETRY_RECORD_CONTENT: 'sometimes',
      }),
    ).toThrow(/AGENT_TELEMETRY_RECORD_CONTENT/);
  });
});
