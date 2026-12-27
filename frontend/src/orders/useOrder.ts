import { useCallback, useEffect, useState } from 'react';
import { request, friendlyError } from '../api/http';
import type { Order } from '../api/types';

export const stages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
export const statusLabels: Record<string, string> = {
  PLACED: 'Order placed', ACCEPTED: 'Restaurant accepted', PREPARING: 'Preparing your food',
  OUT_FOR_DELIVERY: 'Out for delivery', DELIVERED: 'Delivered', CANCELLED: 'Cancelled',
};
const finished = (status: string) => ['DELIVERED', 'CANCELLED'].includes(status);

export function useOrder(token: string, setChatError: (value: string) => void, initial?: Order) {
  const [order, save] = useState<Order | undefined>(initial ?? undefined);
  const [trackingError, setTrackingError] = useState(false);
  const [revision, refresh] = useState(0);
  const [orderActionBusy, setOrderActionBusy] = useState(false);

  const setOrder = useCallback((next: Order) => {
    save(current => {
      if (current?.id !== next.id) return next;
      if (finished(current.status)) return current;
      if (next.status !== 'CANCELLED' && stages.indexOf(next.status) < stages.indexOf(current.status)) return current;
      return next;
    });
    setTrackingError(false);
  }, []);

  async function cancelOrder() {
    if (orderActionBusy || !order?.id || !['PLACED', 'ACCEPTED'].includes(order.status)) return;
    setOrderActionBusy(true);
    setChatError('');
    try {
      setOrder(await request<Order>('/api/orders/' + encodeURIComponent(order.id) + '/cancel', token, {
        method: 'POST', body: '{}',
      }));
    } catch (error) {
      setChatError(friendlyError(error));
      refresh(n => n + 1);
    } finally {
      setOrderActionBusy(false);
    }
  }

  const activeId = order && !finished(order.status) ? order.id : undefined;
  useEffect(() => {
    if (!token || !activeId) return;
    const events = new EventSource('/api/orders/' + encodeURIComponent(activeId) + '/events');
    events.addEventListener('order', event => {
      if (events.readyState === EventSource.CLOSED) return;
      try {
        const next = JSON.parse(event.data) as Order;
        if (next.id === activeId) setOrder(next);
        if (finished(next.status)) events.close();
      } catch { setTrackingError(true); }
    });
    events.onerror = () => setTrackingError(true);
    return () => events.close();
  }, [token, activeId, revision, setOrder]);
  return { order, setOrder, orderActionBusy, cancelOrder, trackingError, retryTracking: () => refresh(n => n + 1) };
}

