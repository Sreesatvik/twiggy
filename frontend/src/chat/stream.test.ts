import { test } from 'node:test';
import assert from 'node:assert/strict';
import { streamTurn } from './stream';
import { expired } from '../orders/useExpired';
import { deliveryLabel } from '../shared/format';
import type { Cart, Trace } from '../api/types';

async function receive(text: string) {
  const original = globalThis.fetch;
  let trace: Trace[] = [];
  let cart: Cart | undefined;
  let conversation = '';
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
  try {
    const result = await streamTurn({
      signal: new AbortController().signal, token: 'fixture', conversationId: '',
      turn: { messages: [], turnId: 'fixture' },
      setConversationId: id => { conversation = id; },
      setCart: next => { cart = next; },
      setTrace: next => { trace = typeof next === 'function' ? next(trace) : next; },
      setActivity: () => {},
    });
    return { result, cart, conversation, trace };
  } finally {
    globalThis.fetch = original;
  }
}

test('split UTF-8 and CRLF frames update one trace row and the cart', async () => {
  const state = await receive([
    ': heartbeat',
    'event: start\ndata: {"conversationId":"one"}',
    'event: tool\ndata: {"name":"add_to_cart","callIndex":1,"status":"RUNNING"}',
    'event: tool\ndata: {"name":"add_to_cart","callIndex":1,"status":"SUCCESS","result":{"items":[],"subtotal":0,"version":4}}',
    'event: result\ndata: {"reply":"₹0","trace":[]}',
    '',
  ].join('\r\n\r\n'));
  assert.equal(state.result.reply, '₹0');
  assert.equal(state.conversation, 'one');
  assert.equal(state.trace.length, 1);
  assert.equal(state.trace[0].status, 'success');
  assert.equal(state.cart?.version, 4);
});

test('interruption and malformed stream never imply success', async () => {
  await assert.rejects(receive(': heartbeat\n\n'), /ended before/);
  await assert.rejects(receive('event: result\ndata: {'), /invalid_stream_response/);
});
test('provider limit is surfaced without a second request', async () => {
  await assert.rejects(receive('event: error\ndata: {"error":"agent_provider_rate_limited"}'), /agent_provider_rate_limited/);
});
test('expired and invalid deadlines block approval', () => {
  assert.equal(expired('invalid'), true);
  assert.equal(expired(new Date(Date.now() - 1000).toISOString()), true);
  assert.equal(expired(new Date(Date.now() + 60000).toISOString()), false);
});
test('a saved city is only shown once', () => {
  assert.equal(deliveryLabel({ addressText: 'Home, Bengaluru', city: 'Bengaluru' }), 'Home, Bengaluru');
});
