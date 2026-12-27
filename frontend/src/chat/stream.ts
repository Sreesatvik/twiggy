import type { Trace, ChatResult, RetryTurn, Cart } from '../api/types';
import type { Dispatch, SetStateAction } from 'react';
function eventFrames(buffer: string): { frames: string[]; rest: string } {
  const split = buffer.split(/\r?\n\r?\n/);
  return { frames: split.slice(0, -1), rest: split.at(-1) ?? '' };
}

type StreamOptions = {
  signal: AbortSignal;
  token: string;
  turn: RetryTurn;
  conversationId: string;
  setConversationId: (id: string) => void;
  setReply?: (text: string) => void;
  setActivity: (activity: string) => void;
  setTrace: Dispatch<SetStateAction<Trace[]>>;
  setCart: (cart: Cart) => void;
};
export async function streamTurn({
  signal,
  token,
  turn,
  conversationId,
  setConversationId,
  setReply,
  setActivity,
  setTrace,
  setCart,
}: StreamOptions): Promise<ChatResult> {
  const response = await fetch('/api/genie/chat', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
    body: JSON.stringify({
      messages: turn.messages,
      turnId: turn.turnId,
      stream: true,
      streamText: true,
      ...(conversationId ? { conversationId } : {}),
      ...(turn.confirmationId ? { approvedConfirmationId: turn.confirmationId } : {}),
    }),
  });
  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({}));
    throw new Error(
      typeof errorBody === 'object' && errorBody && 'error' in errorBody
        ? String(errorBody.error)
        : `Request failed (${response.status})`,
    );
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('text/event-stream') || !response.body) {
    return (await response.json()) as ChatResult;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: ChatResult | undefined;
  const consume = (frame: string) => {
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (!dataLines.length) return;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
    } catch {
      throw new Error('invalid_stream_response');
    }
    if (eventName === 'start') {
      if (typeof payload.conversationId === 'string') setConversationId(payload.conversationId);
      setActivity('Understanding your request');
    } else if (eventName === 'plan') {
      setActivity('Plan ready · checking the menu');
    } else if (eventName === 'status') {
      setActivity('Running Twiggy tools');
    } else if (eventName === 'tool') {
      const callIndex = Number(payload.callIndex);
      const statusText = String(payload.status ?? 'RUNNING');
      const tool: Trace = {
        callIndex,
        name: String(payload.name ?? 'tool'),
        status:
          statusText === 'SUCCESS' ? 'success' : statusText === 'FAILED' ? 'error' : 'running',
        arguments: (payload.arguments && typeof payload.arguments === 'object'
          ? payload.arguments
          : {}) as Record<string, unknown>,
        ...(payload.result === undefined ? {} : { result: payload.result }),
      };
      setTrace((current) =>
        [...current.filter((item) => item.callIndex !== callIndex), tool].sort(
          (a, b) => (a.callIndex ?? 0) - (b.callIndex ?? 0),
        ),
      );
      setActivity(
        `${tool.name.replaceAll('_', ' ')} · ${tool.status === 'running' ? 'in progress' : tool.status}`,
      );
      if (tool.status === 'success' && ['view_cart', 'add_to_cart'].includes(tool.name)) {
        const cart = tool.result as Cart | undefined;
        if (cart && Array.isArray(cart.items) && typeof cart.subtotal === 'number') setCart(cart);
      }
    } else if (eventName === 'delta' && typeof payload.text === 'string') {
      setReply?.(payload.text);
    } else if (eventName === 'result') {
      finalResult = payload as unknown as ChatResult;
    } else if (eventName === 'error') {
      throw new Error(typeof payload.error === 'string' ? payload.error : 'chat_request_failed');
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = eventFrames(buffer);
      buffer = parsed.rest;
      for (const frame of parsed.frames) {
        consume(frame);
        if (finalResult) return finalResult;
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) consume(buffer);
    if (!finalResult) throw new Error('Genie stream ended before returning a result');

    return finalResult;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
