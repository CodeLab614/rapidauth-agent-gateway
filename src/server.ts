import { serve } from '@hono/node-server';

import { createGatewayApp } from './app';
import { loadPrivateKey } from './crypto/keys';
import { parseGatewayEnv } from './env';

const env = parseGatewayEnv(process.env);
const { privateKey, keyFingerprint } = loadPrivateKey(env.privateKeyPem);
const app = createGatewayApp({
  gatewayToken: env.gatewayToken,
  privateKey,
  keyFingerprint,
});

serve({
  fetch: app.fetch,
  port: env.port,
});
