export async function readResponse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error =
      typeof data === 'object' && data && 'error' in data
        ? String(data.error)
        : `Request failed (${response.status})`;
    throw new Error(error);
  }
  return data as T;
}

export async function request<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${token}`);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  return readResponse<T>(await fetch(path, { ...init, headers, credentials: 'same-origin' }));
}

export function friendlyError(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  const messages: Record<string, string> = {
    agent_provider_rate_limited:
      'Genie is busy right now. Your cart was not changed by this turn. Try again in a little while.',
    agent_provider_timeout:
      'Genie took too long to answer. Your turn is saved, so you can retry it without starting over.',
    agent_provider_unavailable:
      'The language service is temporarily unavailable. Your cart is still here; retry when it is back.',
    agent_provider_error:
      'Genie could not understand the request from the language service. You can retry this same turn.',
    agent_queue_full:
      'Genie is handling other requests right now. Your turn is saved; retry it when a slot is available.',
    agent_circuit_open:
      'The language service is recovering from errors. Your turn is saved; try again shortly.',
    agent_limiter_unavailable:
      'Twiggy could not safely check the model request limit. Your turn is saved; retry shortly.',
    turn_already_running: 'This turn is still running. Give it a moment, then try again.',
    cart_can_contain_one_restaurant_only: 'Your cart has food from another restaurant. Remove those items before switching.',
    cart_budget_exceeded: 'This would exceed the budget you set for this cart.',
    cart_eta_exceeded: 'This dish would arrive later than your requested delivery time.',
    cart_food_constraint_conflict: 'This item conflicts with your food restrictions.',
    dish_not_allowed: 'This dish does not meet your diet or allergy rules.',
    checkout_snapshot_changed_preview_again: 'Your order changed. Edit the cart and review it again.',
    delivery_city_mismatch: 'Choose a delivery address in the restaurant city.',
    order_can_no_longer_be_cancelled: 'Cancellation is no longer available. Check the latest order status.',
    invalid_stream_response: 'The reply was interrupted. Retry the same turn to recover it.',
    default_address_required: 'Add a delivery address before asking Genie to prepare an order.',
    restaurant_closed: 'That restaurant has closed for now. Genie can look for another option.',
  };
  return messages[code] ?? (code.replaceAll('_', ' ') || 'Something went wrong. Please try again.');
}
