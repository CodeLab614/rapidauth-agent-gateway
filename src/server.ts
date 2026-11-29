import { serve } from '@hono/node-server';

import { createGatewayApp } from './app';
import { parseGatewayEnv } from './env';

const env = parseGatewayEnv(process.env);
const app = createGatewayApp();

serve({
  fetch: app.fetch,
  port: env.port,
});
