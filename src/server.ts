import { serve } from '@hono/node-server';

import { createGatewayApp } from './app';
import { loadPrivateKey } from './crypto/keys';
import { parseGatewayEnv } from './env';
import { createTelemetryService, registerTelemetryShutdown } from './telemetry/telemetry';
import { createParakeetEngine } from './stt/parakeet-engine';
import { createWhisperTranscriber } from './stt/create-whisper-transcriber';

const env = parseGatewayEnv(process.env);
const { privateKey, keyFingerprint } = loadPrivateKey(env.privateKeyPem);
// Creates only the selected local speech-to-text engine.
const parakeetEngine =
  env.sttEnabled && env.sttEngine === 'parakeet'
    ? createParakeetEngine(env.sttCacheDir)
    : undefined;

// Engine-agnostic transcriber used by the current full-recording endpoint.
const transcriber = !env.sttEnabled
  ? undefined
  : (parakeetEngine?.transcriber ??
    createWhisperTranscriber({ model: env.sttModel, cacheDir: env.sttCacheDir }));
const telemetryService = createTelemetryService(env);
const app = createGatewayApp({
  gatewayToken: env.gatewayToken,
  privateKey,
  keyFingerprint,
  transcriber,
  sttEnabled: env.sttEnabled,
  sttEngine: env.sttEngine,
  sttMaxSessions: env.sttMaxSessions,
  parakeetEngine,
  sttDefaults: { openaiModel: env.sttOpenaiModel, googleModel: env.sttGoogleModel },
  telemetryService,
  langfuse: {
    baseUrl: env.langfuseBaseUrl ?? '',
    publicKey: env.langfusePublicKey ?? '',
    secretKey: env.langfuseSecretKey ?? '',
    environment: env.langfuseEnvironment,
  },
});

if (transcriber !== undefined && env.sttWarmup) {
  // Warm the model in the background; a failure is retried by the first request.
  (parakeetEngine?.warmup() ?? transcriber.warmup()).catch(() => undefined);
}

const server = serve({
  fetch: app.fetch,
  port: env.port,
});
registerTelemetryShutdown(telemetryService, server);
