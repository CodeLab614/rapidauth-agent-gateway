import { serve } from '@hono/node-server';

import { createGatewayApp } from './app';
import { loadPrivateKey } from './crypto/keys';
import { parseGatewayEnv } from './env';
import { createWhisperTranscriber } from './stt/create-whisper-transcriber';

const env = parseGatewayEnv(process.env);
const { privateKey, keyFingerprint } = loadPrivateKey(env.privateKeyPem);
const transcriber = env.sttEnabled
  ? createWhisperTranscriber({ model: env.sttModel, cacheDir: env.sttCacheDir })
  : undefined;
const app = createGatewayApp({
  gatewayToken: env.gatewayToken,
  privateKey,
  keyFingerprint,
  transcriber,
  sttDefaults: { openaiModel: env.sttOpenaiModel, googleModel: env.sttGoogleModel },
});

if (transcriber !== undefined && env.sttWarmup) {
  // Warm the model in the background; a failure is retried by the first request.
  transcriber.warmup().catch(() => undefined);
}

serve({
  fetch: app.fetch,
  port: env.port,
});
