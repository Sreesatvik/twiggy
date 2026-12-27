import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { outputs } from '../mcp/contracts.js';

export async function inspectAll(
  cli: string,
  origin: string,
  token: string,
  dishId: string,
) {
  async function call<K extends keyof typeof outputs>(
    name: K,
    args: Record<string, string> = {},
  ) {
    const result = await promisify(execFile)(
      process.execPath,
      [
        cli,
        '--cli',
        '--server-url',
        origin + '/mcp',
        '--transport',
        'http',
        '--header',
        'Authorization: Bearer ' + token,
        '--method',
        'tools/call',
        '--tool-name',
        name,
        '--tool-args-json',
        JSON.stringify(args),
      ],
      { timeout: 30000, windowsHide: true },
    ).catch(() => {
      // execFile errors include command line arguments. Never print bearer credentials.
      throw new Error('Inspector invocation failed for ' + name);
    });
    const payload = JSON.parse(result.stdout);
    assert.ok(!payload.isError, name + ' failed');
    const value = outputs[name].parse(payload.structuredContent.result);
    console.log('Inspector OK ' + name);
    return value;
  }
  await call('search_restaurants');
  await call('search_menu', { query: 'pani puri' });
  await call('get_menu', { restaurant_id: 'R109' });
  await call('add_to_cart', { dish_id: dishId });
  await call('view_cart');
  const preview = await call('preview_order');
  assert.ok(
    'confirmationId' in preview && !preview.requiresAdditionalConfirmation,
  );
  const order = await call('place_order', {
    confirmation_id: preview.confirmationId,
  });
  assert.ok('id' in order);
  await call('track_order', { order_id: order.id });
  const cancelled = await call('cancel_order', { order_id: order.id });
  assert.ok('status' in cancelled && cancelled.status === 'CANCELLED');
}
