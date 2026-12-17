import { loadEnv } from '@meetmind/shared/env';
import { buildApp } from './app.js';

const env = loadEnv();
const app = await buildApp(env);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}

await app.listen({ host: '0.0.0.0', port: env.API_PORT });
