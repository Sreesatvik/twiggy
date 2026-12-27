import { EventEmitter } from 'node:events';

export const orderChanges = new EventEmitter();
import { prisma } from '../db/client.js';

const activeStatuses = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY'] as const;
type OrderStatus = (typeof activeStatuses)[number] | 'DELIVERED' | 'CANCELLED';

const nextStatus: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'PREPARING',
  PREPARING: 'OUT_FOR_DELIVERY',
  OUT_FOR_DELIVERY: 'DELIVERED',
};

export async function advanceOrders(stepMs: number): Promise<number> {
  const candidates = (
    await Promise.all(
      activeStatuses.map((status) =>
        prisma.orm.public.Order.where({ status })
          .include('events', (events) => events.orderBy((event) => event.createdAt.desc()).limit(1))
          .all(),
      ),
    )
  ).flat();

  let advanced = 0;
  for (const id of new Set(candidates.map(order => order.id))) {
    advanced += await advanceOrder(id, stepMs);
  }
  return advanced;
}

export async function advanceOrder(orderId: string, stepMs: number): Promise<number> {
  const order = await prisma.orm.public.Order.where({ id: orderId })
    .include('events', (events) => events.orderBy((event) => event.createdAt.desc()).limit(1))
    .first();
  if (!order) return 0;
  const next = nextStatus[order.status as OrderStatus];
  const lastEvent = order.events[0];
  if (!next || !lastEvent || lastEvent.createdAt > new Date(Date.now() - stepMs)) return 0;

  const advanced = await prisma.transaction(async (tx) => {
    const changed = await tx.orm.public.Order.where({ id: order.id, status: order.status }).updateAndCount({ status: next });
    if (changed > 0) await tx.orm.public.OrderStatusEvent.create({ orderId: order.id, from: order.status, to: next });
    return changed;
  });
  if (advanced) orderChanges.emit(orderId);
  return advanced;
}

export function startOrderSimulator(): NodeJS.Timeout {
  const stepMs = Number(process.env.ORDER_SIMULATOR_STEP_MS ?? 15000);
  const interval = Math.max(5000, Number.isFinite(stepMs) ? stepMs : 15000);
  let busy = false;
  return setInterval(() => {
    if (busy) return;
    busy = true;
    void advanceOrders(interval)
      .catch((error: unknown) => console.error('Order simulator tick failed:', error))
      .finally(() => { busy = false; });
  }, 5000);
}
