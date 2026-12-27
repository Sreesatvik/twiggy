import { z } from 'zod';
import { createHash } from 'node:crypto';
import { prisma } from '../db/client.js';
import { deliveryEstimate } from './eta.js';
import { dishPolicyIssue, restaurantCanTakeOrders } from './policy.js';

export const avoid = z.array(z.string().trim().min(1).max(60)).max(32);
export const limits = z
  .object({
    avoid: avoid.optional(),
    vegetarian_only: z.boolean().optional(),
    jain_only: z.boolean().optional(),
    max_price: z.number().int().nonnegative().optional(),
    max_eta_minutes: z.number().int().positive().optional(),
  })
  .strict();
export type Limits = z.infer<typeof limits>;
export const edit = z
  .object({
    dish_id: z.string().regex(/^D\d{4}$/),
    quantity: z.number().int().min(1).max(20),
    operation: z.enum(['add', 'set', 'remove']),
  })
  .strict();
export const batch = z
  .object({ version: z.number().int().nonnegative(), edits: z.array(edit).min(1).max(8), limits })
  .strict();

export function mergeLimits(previous: unknown, next: Limits): Limits {
  const prior = limits.parse(previous ?? {});
  const min = (a?: number, b?: number) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));
  return limits.parse({
    avoid: [...new Set([...(prior.avoid ?? []), ...(next.avoid ?? [])])],
    vegetarian_only: prior.vegetarian_only || next.vegetarian_only,
    jain_only: prior.jain_only || next.jain_only,
    max_price: min(prior.max_price, next.max_price),
    max_eta_minutes: min(prior.max_eta_minutes, next.max_eta_minutes),
  });
}
function reject(code: string): never {
  throw Object.assign(new Error(code), { status: 409 });
}

type PolicyDish = Parameters<typeof dishPolicyIssue>[1];
export function checkLimits(
  raw: unknown,
  items: readonly { dish: PolicyDish }[],
  total: number,
  eta: number,
) {
  const rules = limits.parse(raw ?? {});
  if (rules.max_price !== undefined && total > rules.max_price) reject('cart_budget_exceeded');
  if (rules.max_eta_minutes !== undefined && eta > rules.max_eta_minutes) reject('cart_eta_exceeded');
  if (
    items.some(
      ({ dish }) =>
        (rules.jain_only && (!dish.jainFriendly || dish.vegType !== 'veg')) ||
        (rules.vegetarian_only && dish.vegType !== 'veg') ||
        dishPolicyIssue({ diet: 'nonveg', allergens: rules.avoid ?? [] }, dish),
    )
  )
    reject('cart_food_constraint_conflict');
}

type Transaction = Parameters<Parameters<typeof prisma.transaction>[0]>[0];

// A no-op Prisma update holds the user's profile row until commit. This row exists
// even before the first cart, and profile updates acquire the same PostgreSQL lock.
export async function lockCheckout(tx: Transaction, userId: string) {
  const locked = await tx.orm.public.Profile.where({ userId }).updateAndCount({ userId });
  if (!locked) reject('profile_missing');
}

type CartEdit = Omit<z.infer<typeof batch>, 'version'> & { version?: number };

export async function applyEdits(userId: string, body: CartEdit, key?: string) {
  const direct = body.version === undefined;
  const first = body.edits[0];
  const operation = direct ? 'cart_add' : 'cart_edit';
  const payload = direct ? { dishId: first.dish_id, quantity: first.quantity } : body;
  const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return prisma.transaction(async (tx) => {
    await lockCheckout(tx, userId);
    const db = tx.orm.public;
    if (key) {
      const prior = await db.IdempotencyRecord.where({ userId, operation, key }).first();
      if (prior) {
        if (prior.requestHash !== hash || prior.status !== 'COMPLETED') reject('idempotency_key_conflict');
        return true;
      }
    }
    if (direct && first.operation === 'add')
      await db.Cart.upsert({ create: { userId }, update: {}, conflictOn: ['userId'] });
    const cart = await db.Cart.where({ userId }).include('items').first();
    if (!cart && direct) throw Object.assign(new Error('cart_not_found'), { status: 404 });
    if (!cart || (!direct && cart.version !== body.version)) reject('cart_changed');
    const claimed = await db.Cart.where({ id: cart.id, userId, version: cart.version }).updateAndCount({
      version: cart.version + 1,
    });
    if (!claimed) reject('cart_changed');
    const profile = await db.Profile.where({ userId }).first();
    if (!profile) reject('profile_missing');
    const address = await db.Address.where({ userId, archivedAt: null, isDefault: true }).first();
    const counts = new Map(cart.items.map((i) => [i.dishId, i.quantity]));
    for (const e of body.edits) {
      const before = counts.get(e.dish_id) ?? 0;
      if (!before && e.operation !== 'add') throw Object.assign(new Error('cart_item_not_found'), { status: direct ? 404 : 409 });
      if (e.operation === 'remove') {
        counts.delete(e.dish_id);
        continue;
      }
      const count = e.operation === 'set' ? e.quantity : before + e.quantity;
      if (count > 20) reject('quantity_1_to_20_required');
      counts.set(e.dish_id, count);
    }
    const rules = counts.size ? mergeLimits(cart.constraints, body.limits) : {};
    let restaurantId: string | null = null,
      total = 0,
      eta = 0;
    const rows = [];
    for (const [dishId, quantity] of counts) {
      const dish = await db.Dish.where({ id: dishId })
        .include('allergenFacts')
        .include('restaurant', (r) => r.include('hours'))
        .first();
      if (!dish) throw Object.assign(new Error('dish_not_found'), { status: 404 });
      if (!dish.restaurant || !restaurantCanTakeOrders(dish.restaurant)) reject('restaurant_closed');
      if (dish.restaurant.city !== profile.city) reject('delivery_city_mismatch');
      if (restaurantId && restaurantId !== dish.restaurantId) reject('cart_can_contain_one_restaurant_only');
      if (dishPolicyIssue(profile, dish)) throw Object.assign(new Error('dish_not_allowed'), { status: direct ? 403 : 409 });
      const existing = cart.items.find((i) => i.dishId === dishId);
      if (existing && existing.priceEach !== dish.price) reject('cart_prices_changed');
      restaurantId = dish.restaurantId;
      total += dish.price * quantity;
      eta = Math.max(
        eta,
        deliveryEstimate(dish.restaurant, profile, dish.prepMinutes, address ?? undefined).totalMinutes,
      );
      rows.push({ dish, quantity, existing });
    }
    checkLimits(rules, rows, total, eta);
    for (const item of cart.items)
      if (!counts.has(item.dishId))
        await db.CartItem.where({ id: item.id, cartId: cart.id }).deleteAndCount();
    for (const { dish, quantity, existing } of rows) {
      if (existing) await db.CartItem.where({ id: existing.id }).updateFirst({ quantity });
      else await db.CartItem.create({ cartId: cart.id, dishId: dish.id, quantity, priceEach: dish.price });
    }
    await db.Cart.where({ id: cart.id }).updateFirst({
      restaurantId,
      constraints: JSON.parse(JSON.stringify(rules)),
    });
    if (key) await db.IdempotencyRecord.create({
      userId,
      operation,
      key,
      requestHash: hash,
      orderId: null,
      response: { version: cart.version + 1 },
      status: 'COMPLETED',
      expiresAt: new Date(Date.now() + 7 * 86400000),
    });
    return false;
  });
}
