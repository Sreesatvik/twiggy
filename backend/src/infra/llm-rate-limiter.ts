import { createClient } from 'redis';

const reserveSlotScript = `
local t = redis.call('TIME')
local now = (tonumber(t[1]) * 1000) + math.floor(tonumber(t[2]) / 1000)
local interval = tonumber(ARGV[1])
local maxWait = tonumber(ARGV[2])
local nextAt = tonumber(redis.call('GET', KEYS[1]) or '0')
local slot = math.max(now, nextAt)
local waitMs = slot - now
if waitMs > maxWait then return -1 end
local ttl = math.max(interval * 10, maxWait + interval * 2)
redis.call('SET', KEYS[1], tostring(slot + interval), 'PX', ttl)
return waitMs
`;

type RedisClient = ReturnType<typeof createClient>;
let client: RedisClient | undefined;
let connecting: Promise<RedisClient> | undefined;

async function connectedClient(url: string): Promise<RedisClient> {
  if (!client) {
    client = createClient({ url });
    client.on('error', () => undefined);
  }
  if (client.isOpen) return client;
  if (!connecting) {
    connecting = client.connect().then(() => client!).finally(() => { connecting = undefined; });
  }
  return connecting;
}

/** Reserve a project/model-wide call slot. PostgreSQL remains authoritative for commerce state. */
export async function reserveModelSlot(model: string, intervalMs: number): Promise<number> {
  const url = process.env.REDIS_URL;
  if (!url) return 0;
  const configuredWait = Number(process.env.LLM_MAX_QUEUE_WAIT_MS ?? 120_000);
  const maxWaitMs = Number.isFinite(configuredWait) && configuredWait >= 0 ? configuredWait : 120_000;
  try {
    const redis = await connectedClient(url);
    const result = await redis.eval(reserveSlotScript, {
      keys: [`ratelimit:llm:${model}`],
      arguments: [String(intervalMs), String(maxWaitMs)],
    });
    const waitMs = Number(result);
    if (!Number.isFinite(waitMs) || waitMs < 0) {
      throw Object.assign(new Error('Shared model request queue is full'), { status: 503, code: 'LLM_QUEUE_FULL' });
    }
    return waitMs;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && ['LLM_QUEUE_FULL'].includes(String((error as { code: unknown }).code))) throw error;
    throw Object.assign(new Error('Redis is configured but the shared model limiter is unavailable'), { status: 503, code: 'LLM_GATE_UNAVAILABLE' });
  }
}
