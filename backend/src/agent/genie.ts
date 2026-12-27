import { outputs } from '../mcp/contracts.js';
import { localPlan, exclusions, filtersFor, conflict, type Previous, type ProfileRules } from './intent.js';
import { mergeLimits } from '../services/cart-edits.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { modelPlan, validPlan, type Plan } from './planner.js';

type ChatMessage = { role: 'user' | 'assistant'; content: string };
type ToolTrace = {
  name: string;
  arguments: Record<string, unknown>;
  status: 'success' | 'error' | 'awaiting_confirmation';
  result?: unknown;
};
type SavedToolStep = {
  callIndex: number;
  requestHash: string;
  name: string;
  arguments: Record<string, unknown>;
  status: 'success' | 'error';
  result: unknown;
};
type ToolCallUpdate = {
  callIndex: number;
  requestHash: string;
  name: string;
  arguments: Record<string, unknown>;
  status: 'RUNNING' | 'SUCCESS' | 'FAILED';
  result?: unknown;
};
type DishCandidate = {
  dishId: string;
  dishName: string;
  restaurantId: string;
  restaurantName: string;
  price: number;
  eta?: { totalMinutes?: number };
  spiceLevel?: number;
};
function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toolError(message: string) {
  return { error: message };
}

function normalize(value: string): string[] {
  return value
    .toLocaleLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2);
}

function catalogQuery(value: string): string | undefined {
  const nonDishWords = new Set([
    'the',
    'this',
    'that',
    'item',
    'one',
    'find',
    'show',
    'search',
    'order',
    'add',
    'want',
    'like',
    'please',
    'can',
    'get',
    'from',
    'at',
    'for',
    'vegetarian',
    'vegetarianfood',
    'veg',
    'vegan',
    'jain',
    'dish',
    'dishes',
    'food',
    'meal',
    'something',
    'anything',
    'spicy',
    'mild',
    'less',
    'more',
    'under',
    'below',
    'within',
    'arrive',
    'arrives',
    'delivered',
    'delivery',
    'minutes',
    'minute',
    'mins',
    'min',
    'light',
    'lunch',
    'dinner',
    'breakfast',
    'office',
    'team',
    'group',
    'party',
    'everyone',
  ]);
  const aliases: Record<string, string> = {
    biryanis: 'biryani',
    curries: 'curry',
    dosas: 'dosa',
    rotis: 'roti',
  };
  const words = normalize(value)
    .filter((word) => !nonDishWords.has(word) && !/^\d+$/.test(word))
    .map((word) => aliases[word] ?? word);
  return words.length ? words.join(' ') : undefined;
}

function sortedCandidates(value: unknown): DishCandidate[] {
  const result = outputs.search_menu.safeParse(value);
  if (!result.success) return [];
  return result.data.dishes.sort(
    (a, b) => a.price - b.price || a.eta.totalMinutes - b.eta.totalMinutes || b.dishRating - a.dishRating,
  );
}

function messageText(value: unknown): string {
  const row = asRecord(value);
  return Array.isArray(row.items) && row.items.length
    ? row.items
        .map((raw) => {
          const item = asRecord(raw);
          const dish = asRecord(item.dish);
          return `${String(item.quantity ?? 1)} x ${String(dish.name ?? 'item')} (₹${String(item.priceEach ?? '?')})`;
        })
        .join(', ')
    : 'empty';
}

function previewReply(preview: Record<string, unknown>): string {
  const items = Array.isArray(preview.items)
    ? preview.items.map((raw) => {
        const item = asRecord(raw);
        return `${String(item.quantity ?? 1)} × ${String(item.dishName ?? 'dish')} (₹${String(item.lineTotal ?? '?')})`;
      })
    : [];
  const total = typeof preview.total === 'number' ? preview.total : '?';
  const eta = typeof preview.deliveryEtaMinutes === 'number' ? preview.deliveryEtaMinutes : '?';
  const highValue = preview.requiresAdditionalConfirmation === true;
  return `Cart preview:\n${items.map((item) => `• ${item}`).join('\n')}\nTotal: ₹${total} · ETA: ${eta} minutes. ${highValue ? 'This needs approval in Twiggy’s authenticated web experience.' : 'Say yes if you want me to place this order.'}`;
}

export async function runGenieChat(input: {
  token: string;
  profile: ProfileRules;
  prior?: Previous[];
  messages: ChatMessage[];
  approvedConfirmationId?: string;
  turnId?: string;
  savedPlan?: unknown;
  savedSteps?: unknown;
  onPlan?: (plan: unknown) => Promise<void>;
  onExecutionStart?: () => Promise<void>;
  onToolCall?: (step: ToolCallUpdate) => Promise<void>;
}): Promise<{
  reply: string;
  trace: ToolTrace[];
  usage: { inputTokens: number; outputTokens: number };
  pendingConfirmation?: Record<string, unknown>;
  placedOrder?: unknown;
  outcome?: 'NO_MATCH' | 'NEEDS_CLARIFICATION';
}> {
  const mcpUrl = `http://127.0.0.1:${Number(process.env.PORT ?? 3000)}/mcp`;
  const client = new Client({ name: 'twiggy-genie-web', version: '0.1.0' });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { authorization: `Bearer ${input.token}` } },
  });
  const trace: ToolTrace[] = [];

  let inputTokens = 0;
  let outputTokens = 0;
  let callIndex = 0;
  const savedSteps = Array.isArray(input.savedSteps)
    ? input.savedSteps.filter((step): step is SavedToolStep => {
        const candidate = asRecord(step);
        return (
          Number.isInteger(candidate.callIndex) &&
          typeof candidate.requestHash === 'string' &&
          typeof candidate.name === 'string' &&
          candidate.status === 'success'
        );
      })
    : [];

  try {
    await client.connect(transport);
    const call = async (
      name: string,
      args: Record<string, unknown> = {},
    ): Promise<{ ok: boolean; value: unknown }> => {
      const index = callIndex++;
      const toolArguments =
        name === 'add_to_cart' && input.turnId
          ? { ...args, idempotency_key: `${input.turnId}:${index}` }
          : args;
      const requestHash = JSON.stringify({ name, arguments: toolArguments });
      const saved = savedSteps.find((step) => step.callIndex === index && step.requestHash === requestHash);
      if (saved) {
        trace.push({ name, arguments: args, status: saved.status, result: saved.result });
        return { ok: saved.status === 'success', value: saved.result };
      }
      await input.onToolCall?.({
        callIndex: index,
        requestHash,
        name,
        arguments: toolArguments,
        status: 'RUNNING',
      });
      try {
        const result = await client.callTool({ name, arguments: toolArguments });
        const structured = asRecord(result.structuredContent);
        const value = structured.result ?? result.content;
        const ok = result.isError !== true && !asRecord(value).error;
        trace.push({ name, arguments: args, status: ok ? 'success' : 'error', result: value });
        await input.onToolCall?.({
          callIndex: index,
          requestHash,
          name,
          arguments: toolArguments,
          status: ok ? 'SUCCESS' : 'FAILED',
          result: value,
        });
        return { ok, value };
      } catch (error) {
        const value = toolError(error instanceof Error ? error.message : 'MCP tool failed');
        trace.push({ name, arguments: args, status: 'error', result: value });
        await input.onToolCall?.({
          callIndex: index,
          requestHash,
          name,
          arguments: toolArguments,
          status: 'FAILED',
          result: value,
        });
        return { ok: false, value };
      }
    };

    const latest = input.messages.at(-1)?.content.trim() ?? '';
    const lower = latest.toLocaleLowerCase().replace(/[.!\s]+$/g, '');

    const finish = (reply: string) => ({ reply, trace, usage: { inputTokens, outputTokens } });
    const unavailable = (text: string) => ({ ...finish(text), outcome: 'NO_MATCH' as const });
    const prior = input.prior ?? [];
    const last = prior[0];
    const recentOrder = prior.find((p) => p.state === 'PLACED');
    const orderId = asRecord(recentOrder?.result.placedOrder).id;
    const explicitYes = /^(yes|yes please|yes, place this order now|yeah|yep|haan|ha|confirm|place it)$/.test(
      lower,
    );
    const pending =
      last?.state === 'PREVIEW_READY' ? asRecord(last.result.pendingConfirmation).confirmationId : undefined;
    const confirm = input.approvedConfirmationId ?? (typeof pending === 'string' ? pending : undefined);
    if (explicitYes) {
      if (last?.state === 'NO_MATCH' && !input.approvedConfirmationId) {
        const previous = {
          filters: filtersFor(last.text),
          avoid: [...new Set(prior.flatMap((p) => exclusions(p.text)))],
        };
        const matches = await call('search_menu', { ...previous.filters, avoid: previous.avoid });
        if (!matches.ok) return finish("I couldn't load alternatives. Please try again.");
        const dishes = sortedCandidates(matches.value).slice(0, 6);
        if (!dishes.length)
          return unavailable('No matching alternatives are available. Would you like to change the cuisine?');
        return finish(
          'Here are alternatives matching your restrictions:\n' +
            dishes.map((d) => d.dishName + ' at ' + d.restaurantName + ' - INR ' + d.price).join('\n'),
        );
      }
      if (!confirm) return finish('There is no current preview to confirm. Which dish would you like?');
      await input.onExecutionStart?.();
      const result = await call('place_order', { confirmation_id: confirm });
      if (!result.ok)
        return finish(
          asRecord(result.value).code === 'trusted_web_approval_required'
            ? 'Approve the total in Twiggy before confirming.'
            : 'I could not place this order. Please review the cart again.',
        );
      return {
        ...finish('Your order is placed. I’ll keep you updated on its status.'),
        placedOrder: result.value,
      };
    }
    if (/^(no|nope|nah|nahi|stop|never mind|never mind,? cancel|no thanks)$/.test(lower))
      return finish('Okay, I won’t place an order.');
    if (input.approvedConfirmationId) return finish('I need an explicit yes before placing this order.');
    if (/^(?:please )?(?:show|view|open|check)?\s*(?:me )?(?:my |the )?cart$/.test(lower)) {
      await input.onExecutionStart?.();
      const result = await call('view_cart');
      return finish(
        result.ok
          ? `Your cart: ${messageText(result.value)}. Subtotal: ₹${String(asRecord(result.value).subtotal)}.`
          : 'I could not load your cart right now.',
      );
    }
    const tracking =
      /^(track|cancel|where is|where’s|where's|status of|check status of)(?: my| the)?(?: order)?(?: ([a-z0-9_-]{6,}))?\??$/i.exec(
        latest.trim().replace(/[.!]+$/, ''),
      );
    if (tracking) {
      const cancel = tracking[1].toLowerCase() === 'cancel';
      const target = tracking[2] ?? orderId;
      if (!target || lower === 'cancel') return finish('Which order ID do you mean?');
      await input.onExecutionStart?.();
      const result = await call(cancel ? 'cancel_order' : 'track_order', { order_id: target });
      if (!result.ok)
        return finish(
          cancel
            ? 'I couldn’t cancel that order. It may be too far along.'
            : 'I couldn’t find that order. What is its ID?',
        );
      return finish(
        cancel ? 'The order was cancelled.' : `Order status: ${String(asRecord(result.value).status)}.`,
      );
    }
    const previousRequests: string[] = [];
    for (const p of prior) {
      if (p.state === 'PLACED' || /^(no|stop|never mind)$/i.test(p.text)) break;
      previousRequests.push(p.text);
    }
    const extra = [...new Set([latest, ...previousRequests].flatMap(exclusions))];
    if (/^(?:do not|don't|dont|never)\s+(?:order|buy|add|place|cancel|remove|change)/i.test(latest))
      return finish('No changes made.');
    const conflictWith = /^(remove|delete)\b/i.test(latest)
      ? undefined
      : conflict(latest, input.profile, extra);
    if (conflictWith)
      return unavailable(
        `I can’t recommend that because it conflicts with your ${conflictWith} restriction. Would you like an alternative?`,
      );
    if (/\b(allerg(?:y|ic)|intolerant)\b/i.test(latest) && !exclusions(latest).length)
      return finish('Which ingredient do you need to avoid?');
    const direct = localPlan(latest);
    if (direct?.action === 'clarify' && direct.question) return finish(direct.question);
    const cartResult = await call('view_cart');
    if (!cartResult.ok) return finish('I couldn’t load your cart. Please retry before making changes.');
    const cart = asRecord(cartResult.value);
    const existing = Array.isArray(cart.items) ? cart.items.map(asRecord) : [];
    const cartSummary = messageText(cart);
    let requestText = latest;
    let selectedId: string | undefined;
    let selectedKitchen: string | undefined;
    if (
      last?.state === 'NEEDS_CLARIFICATION' &&
      /^(make it|set (the )?quantity to|change it to) /i.test(last.text) &&
      /^[a-z ]+$/i.test(latest) &&
      !localPlan(latest)
    ) {
      requestText = last.text.replace(/^(make it|set (the )?quantity to|change it to)/i, 'make ' + latest);
    }
    if (
      /^(?:add|order|get me) (?:the )?(first|second|third|fourth|fifth|sixth|that|it)(?: one)?$/i.test(latest)
    ) {
      const steps = last?.result.trace;
      const found = Array.isArray(steps)
        ? steps.map(asRecord).find((s) => s.name === 'search_menu')
        : undefined;
      const options = sortedCandidates(found?.result);
      const index = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'].findIndex((w) =>
        lower.includes(w),
      );
      const choice = options[index < 0 && options.length === 1 ? 0 : index];
      if (!choice || last?.state !== 'COMPLETE') return finish('Which dish do you mean?');
      selectedId = choice.dishId;
      selectedKitchen = choice.restaurantId;
      requestText = 'order ' + choice.dishName;
    }
    let plan = validPlan(input.savedPlan) ?? (requestText === latest ? direct : localPlan(requestText));
    if (
      !plan &&
      last?.state === 'NEEDS_CLARIFICATION' &&
      /^(?:order|get me|add|buy)\b/i.test(last.text) &&
      /^[a-z ]+$/i.test(latest)
    ) {
      plan = localPlan('order ' + latest);
    }
    if (
      !plan &&
      last?.state === 'NEEDS_CLARIFICATION' &&
      /^[a-z ]+$/i.test(latest) &&
      latest.split(' ').length <= 5 &&
      !/^(?:preview|review|checkout|check out)/i.test(latest)
    ) {
      plan = localPlan('find ' + latest);
    }
    if (!plan && /^(?:preview|review|checkout|check out)(?: (?:my )?(?:order|cart))?$/i.test(latest)) {
      if (!existing.length) return finish('Your cart is empty. Which dish would you like?');
      await input.onExecutionStart?.();
      return await makePreview();
    }
    async function makePreview() {
      const result = await call('preview_order');
      if (!result.ok) {
        const reason = asRecord(result.value).code;
        return finish(
          reason === 'default_address_required'
            ? 'Your items are in the cart. Save a delivery address before checkout.'
            : reason === 'restaurant_closed'
              ? 'The restaurant is closed. Your order was not placed.'
              : 'I couldn’t prepare a preview. Review the cart before confirming.',
        );
      }
      const pendingConfirmation = asRecord(result.value);
      return { ...finish(previewReply(pendingConfirmation)), pendingConfirmation };
    }
    if (!plan) {
      const parsed = await modelPlan(
        latest,
        cartSummary,
        previousRequests
          .slice(0, 4)
          .reverse()
          .map((t) => t.slice(0, 300)),
      );
      inputTokens = parsed.inputTokens;
      outputTokens = parsed.outputTokens;
      plan = parsed.plan;
      if (!plan)
        return finish('I couldn?t understand that request. Which dish or cuisine should I look for?');
    }
    if (
      /\b(?:do not|don['’]?t|dont|never|without my permission)\b/i.test(latest) &&
      ['build_cart', 'edit_cart'].includes(plan.action)
    )
      return finish('I left your cart unchanged. What would you like to do?');
    const isSwap = /\b(swap|replace|trade)\b/i.test(latest);
    const lessSpicy = isSwap && /less spicy/i.test(latest);
    const previousFilters = previousRequests
      .slice()
      .reverse()
      .reduce((all, t) => ({ ...all, ...filtersFor(t) }), {} as NonNullable<Plan['filters']>);
    const active = { ...previousFilters, ...plan.filters, ...filtersFor(latest) };
    if (active.max_eta_minutes === 0) return finish('What delivery time in minutes should I use?');
    if (filtersFor(latest).min_spice_level !== undefined) delete active.max_spice_level;
    if (lessSpicy || active.max_spice_level !== undefined) delete active.min_spice_level;
    const rules = mergeLimits(cart.constraints, {
      avoid: extra,
      vegetarian_only: active.vegetarian_only,
      jain_only: active.jain_only,
      max_price: active.max_price,
      max_eta_minutes: active.max_eta_minutes,
    });
    const filters = { ...active, ...rules };
    await input.onPlan?.(plan);
    if (plan.action === 'clarify' || plan.action === 'reply') {
      const question = plan.question?.split('?')[0].trim();
      return finish(question ? question + '?' : 'Which dish or cuisine would you like?');
    }
    await input.onExecutionStart?.();
    const noMatch = (query?: string, withinCart = false) => {
      const details = [
        filters.cuisine,
        filters.max_price !== undefined ? `₹${filters.max_price} or less` : null,
        filters.max_eta_minutes ? `${filters.max_eta_minutes} minutes or less` : null,
        filters.min_spice_level ? 'spicy' : null,
      ].filter(Boolean);
      const avoid = extra.length ? ' while avoiding ' + extra.join(', ') : '';
      const note = details.length ? ' with ' + details.join(', ') : '';
      return unavailable(
        `I couldn’t find a safe matching dish${query ? ' for ' + query : ''}${withinCart ? ' at your cart’s restaurant' : ' in ' + input.profile.city}${note}${avoid}. Your cart is unchanged. Would you like an alternative?`,
      );
    };
    if (plan.action === 'search') {
      const query = catalogQuery(plan.query || '');
      const result = await call('search_menu', { query, ...filters });
      if (!result.ok) return finish('Menu search is unavailable. Please try again.');
      const choices = sortedCandidates(result.value).slice(0, 6);
      if (!choices.length) return noMatch(query);
      const title = extra.length
        ? `Here are alternatives that avoid ${extra.join(', ')}:`
        : 'Here are matches for your preferences:';
      return finish(
        title +
          '\n' +
          choices
            .map(
              (d) => `• ${d.dishName} at ${d.restaurantName} — ₹${d.price}, about ${d.eta?.totalMinutes} min`,
            )
            .join('\n'),
      );
    }
    if (
      !/\b(order|buy|purchase|get me|bring|add|swap|replace|trade|remove|delete|make|change|set|double|for two|for three|for four|for \d+)\b/i.test(
        requestText,
      ) &&
      last?.state !== 'NEEDS_CLARIFICATION'
    )
      return finish('Would you like to browse or add an item to your cart?');
    const items = plan.items?.length
      ? plan.items
      : plan.query
        ? [{ query: plan.query, quantity: 1, operation: 'add' as const }]
        : [];
    if (plan.action === 'build_cart' && items.some((i) => i.operation && i.operation !== 'add'))
      return finish('Which cart change did you mean?');
    if (!items.length) return finish('Which dish would you like?');
    type Edit = { dish_id: string; operation: 'add' | 'remove' | 'set'; quantity: number };
    const edits: Edit[] = [];
    const additions: Array<{ quantity: number; candidates: DishCandidate[] }> = [];
    const restaurant = asRecord(existing[0]?.dish).restaurantId ?? selectedKitchen;
    let swapQuantity = 1;
    let spiceCap: number | undefined;
    let base = Number(cart.subtotal);
    for (const item of items) {
      const operation = plan.action === 'build_cart' ? 'add' : item.operation;
      if (!operation) return finish('What change should I make to your cart?');
      if (operation === 'add') continue;
      const target = catalogQuery(item.query);
      if (!target && !/^(it|this|that|this item|the item|one)$/i.test(item.query))
        return finish('Which cart item should I change?');
      const matches = existing.filter((row) => {
        if (!target) return existing.length === 1;
        const words = normalize(String(asRecord(row.dish).name));
        return target.split(' ').every((w) => words.includes(w));
      });
      if (matches.length !== 1)
        return finish(
          existing.length
            ? 'Which cart item should I change?'
            : 'Your cart is empty. Which dish should I add?',
        );
      const row = matches[0];
      if (edits.some((e) => e.dish_id === row.dishId))
        return finish('Which change should I make to that item?');
      if (isSwap) {
        swapQuantity = Number(row.quantity);
        if (lessSpicy) {
          spiceCap = Number(asRecord(row.dish).spiceLevel) - 1;
          if (spiceCap < 0)
            return finish('That dish is already at the lowest spice level. Your cart is unchanged.');
        }
      }
      base += ((operation === 'remove' ? 0 : item.quantity) - Number(row.quantity)) * Number(row.priceEach);
      edits.push({ dish_id: String(row.dishId), quantity: item.quantity, operation });
    }
    if (isSwap && (!edits.some((e) => e.operation === 'remove') || !items.some((i) => i.operation === 'add')))
      return finish('Which dish should I replace, and with what?');
    for (const item of items) {
      if (plan.action === 'edit_cart' && item.operation !== 'add') continue;
      const query = selectedId ? undefined : catalogQuery(item.query);
      if (!query && !lessSpicy && !Object.keys(active).length && !selectedId)
        return finish('Which dish should I add?');
      const quantity = isSwap ? swapQuantity : item.quantity;
      const found = await call('search_menu', {
        ...filters,
        query,
        restaurant_id: restaurant,
        ...(spiceCap === undefined ? {} : { max_spice_level: spiceCap }),
      });
      if (!found.ok) return finish('Menu search failed. Your cart is unchanged. Please try again.');
      const candidates = sortedCandidates(found.value)
        .filter((d) => !selectedId || d.dishId === selectedId)
        .filter((d) => !isSwap || !edits.some((e) => e.dish_id === d.dishId));
      if (!candidates.length) return noMatch(query, !!restaurant);
      additions.push({ quantity, candidates });
    }
    // Select a common kitchen across all requested dishes before mutating anything.
    const kitchens = new Set(additions[0]?.candidates.map((d) => d.restaurantId));
    let best: Edit[] | undefined;
    let total = additions.length ? Infinity : base;
    for (const kitchen of kitchens) {
      const proposed: Edit[] = [];
      let cost = base;
      for (const group of additions) {
        const dish = group.candidates.find((d) => d.restaurantId === kitchen);
        if (!dish) break;
        proposed.push({ dish_id: dish.dishId, quantity: group.quantity, operation: 'add' });
        cost += dish.price * group.quantity;
      }
      if (proposed.length === additions.length && cost < total) {
        best = proposed;
        total = cost;
      }
    }
    if (additions.length && !best)
      return unavailable('I couldn’t find one restaurant with all those dishes. Which dish should I keep?');
    edits.push(...(best ?? []));
    if (rules.max_price !== undefined && total > rules.max_price)
      return finish(
        `The cart would total ₹${total}, above your ₹${rules.max_price} limit. Nothing changed. Would you like a smaller quantity?`,
      );
    const [first, ...rest] = edits;
    if (!first) return finish('Which dish should I add?');
    const changed = await call('add_to_cart', {
      ...first,
      additional_edits: rest,
      expected_version: cart.version,
      limits: rules,
    });
    if (!changed.ok) {
      const code = asRecord(changed.value).code;
      if (code === 'restaurant_closed') return finish('The restaurant closed. No items were added.');
      if (code === 'cart_food_constraint_conflict')
        return finish('The cart conflicts with your food restrictions. Which dish should I remove?');
      return finish('I couldn’t verify that cart change. Check your cart before trying again.');
    }
    if (asRecord(changed.value).subtotal === 0) return finish('Your cart is now empty.');
    return await makePreview();
  } finally {
    await transport.terminateSession().catch(() => undefined);
    await client.close().catch(() => undefined);
  }
}
