import path from 'node:path';
import { existsSync } from 'node:fs';
import dotenv from 'dotenv';
import Cerebras from '@cerebras/cerebras_cloud_sdk';
import { createApiApp, type CerebrasClientLike } from './api.js';
import { protectSdkDebugLogging } from './security.js';

const rootEnv = path.resolve(process.cwd(), 'server/.env');
const localEnv = path.resolve(process.cwd(), '.env');
dotenv.config({ path: process.env.CEREBRAS_ENV_PATH ?? (existsSync(rootEnv) ? rootEnv : localEnv) });

protectSdkDebugLogging();

const port = Number(process.env.PORT) || 8787;
const defaultModel = process.env.CEREBRAS_MODEL?.trim() || 'gpt-oss-120b';
const app = createApiApp({
  getEnvironmentKey: () => process.env.CEREBRAS_API_KEY,
  defaultModel,
  createClient: (apiKey, timeoutMs) =>
    new Cerebras({ apiKey, maxRetries: 0, timeout: timeoutMs }) as unknown as CerebrasClientLike,
});

app.listen(port, () => {
  console.log(`ThinkTank API listening on http://localhost:${port}`);
  console.log(
    `Cerebras model: ${defaultModel} · environment API key ${process.env.CEREBRAS_API_KEY?.trim() ? 'configured' : 'not configured'}`,
  );
});
