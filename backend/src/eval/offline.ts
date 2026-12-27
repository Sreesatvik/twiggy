import 'dotenv/config';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';

if (
  process.env.NODE_ENV === 'production' ||
  !['localhost', '127.0.0.1', '[::1]'].includes(new URL(process.env.DATABASE_URL ?? 'about:blank').hostname)
)
  throw new Error('Offline evaluations require a local development database.');
const socket = createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const address = socket.address();
if (!address || typeof address === 'string') throw new Error('No test port');
await new Promise<void>((resolve) => socket.close(() => resolve()));
const origin = 'http://127.0.0.1:' + address.port;
const env = {
  ...process.env,
  PORT: String(address.port),
  API_BASE_URL: origin,
  LLM_API_KEY: '',
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LLM_MODEL: 'offline-rules',
  EVAL_DELAY_MS: '0',
  EVAL_SAMPLE_COUNT: '40',
  EVAL_RESUME: 'false',
  ORDER_SIMULATOR_STEP_MS: '315360000000',
};
function run(file: string) {
  return spawn(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), file], {
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
}
const api = run('backend/src/app.ts');
try {
  let ready = false;
  for (let i = 0; i < 80 && api.exitCode === null; i++) {
    if (
      await fetch(origin + '/health')
        .then((r) => r.ok)
        .catch(() => false)
    ) {
      ready = true;
      break;
    }
    await delay(200);
  }
  if (!ready) throw new Error('Local API could not start');
  console.log('Offline evaluation using real MCP and PostgreSQL. Model disabled.');
  const [code] = await once(run('backend/src/eval/run.ts'), 'exit');
  process.exitCode = code ?? 1;
} finally {
  api.kill();
}
