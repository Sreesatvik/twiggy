import { z } from 'zod';
﻿import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { outputs } from '../mcp/contracts.js';

const url = new URL(
  process.argv[2] ?? process.env.TWIGGY_PUBLIC_URL ?? 'http://localhost:3000',
);
assert.ok(
  !url.username &&
    !url.password &&
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))),
  'Use an HTTPS origin or a local development address',
);
const endpoint = new URL('/mcp', url);
const unauthorized = await fetch(endpoint, {
  method: 'POST',
  redirect: 'error',
  headers: { 'Content-Type': 'application/json' },
  body: '{}',
});
assert.equal(unauthorized.status, 401, 'Missing bearer token must be rejected');
const created = await fetch(new URL('/api/eval/token', url), {
  method: 'POST',
  redirect: 'error',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    city: 'Bengaluru',
    diet: 'veg',
    allergens: ['peanut'],
    budget: 500,
  }),
});
assert.ok(created.ok, 'Could not create evaluation profile');
const { token } = (await created.json()) as { token: string };
assert.ok(token);
const client = new Client({
  name: 'twiggy-deployment-check',
  version: '1.0.0',
});
const transport = new StreamableHTTPClientTransport(endpoint, {
  requestInit: {
    redirect: 'error',
    headers: { authorization: 'Bearer ' + token },
  },
});
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    Object.keys(outputs).sort(),
  );
  for (const tool of tools)
    assert.ok(tool.outputSchema?.properties?.result, tool.name);
  for (const name of [
    'view_cart',
    'search_restaurants',
    'search_menu',
  ] as const) {
    const response = await client.callTool({ name, arguments: {} });
    assert.ok(!response.isError, name);
    z.object({ result: outputs[name] }).parse(response.structuredContent);
  }
  console.log(
    'PASS',
    endpoint.href,
    'authentication, nine tool schemas, cart and both searches. No orders or model calls.',
  );
} finally {
  await transport.terminateSession().catch(() => undefined);
  await client.close();
}
