import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import type {
  Session,
  Profile,
  Address,
  Cart,
  ChatMessage,
  ChatResult,
  Dish,
  Preview,
  RetryTurn,
  Trace,
} from '../api/types';
import { request, readResponse, friendlyError } from '../api/http';
import { streamTurn } from '../chat/stream';
import { expired, useExpired } from '../orders/useExpired';
import { useOrder } from '../orders/useOrder';
export function useOrdering(session: Session, initialDraft: string) {
  const { token, csrfToken } = session;
  const [sheet, setSheet] = useState(false);
  const [history, setHistory] = useState<Record<number, { dishes: Dish[]; steps: Trace[] }>>({});
  function newChat() {
    if (locked) return;
    setHistory({});
    setMessages([]);
    setConversationId('');
    setDraft('');
    setTrace([]);
    setChatError('');
    setRetryTurn(undefined);
    invalidatePreview();
  }
  const [editing, setEditing] = useState(false);
  const [conversationId, setConversationId] = useState(session.conversationId ?? '');
  const [partial, setPartial] = useState('');
  useEffect(() => {
    try {
      sessionStorage.setItem('twiggy.workspace', JSON.stringify({ csrfToken, conversationId }));
    } catch { /* Private browsing may block session storage. */ }
  }, [csrfToken, conversationId]);
  const [profile, setProfile] = useState(session.profile);
  const [addresses, setAddresses] = useState(session.addresses);
  const [messages, setMessages] = useState<ChatMessage[]>(session.messages ?? []);
  const [draft, setDraft] = useState(initialDraft);
  const [cart, saveCart] = useState(session.cart);
  const [cartError, setCartError] = useState(false);
  const setCart = useCallback((next: Cart) => {
    saveCart(current => (current.version ?? -1) > (next.version ?? -1) ? current : next);
    setCartError(false);
  }, []);
  const stream = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => stream.current?.abort(), []);
  const [trace, setTrace] = useState<Trace[]>([]);
  const [activity, setActivity] = useState('Ready when you are');
  const [preview, setPreview] = useState<Preview>();
  const previewExpired = useExpired(preview?.expiresAt);
  const [highValueApproved, setHighValueApproved] = useState(false);
  const [highValueAcknowledged, setHighValueAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [chatError, setChatError] = useState('');
  const [retryTurn, setRetryTurn] = useState<RetryTurn>();
  const [showSettings, setShowSettings] = useState(false);
  const { order, setOrder, cancelOrder, orderActionBusy, trackingError, retryTracking } = useOrder(token, setChatError, session.order);
  function openSettings() {
    setSheet(false);
    setShowSettings(true);
  }
  function invalidatePreview() {
    setHistory({});
    setPreview(undefined);
    setHighValueApproved(false);
    setHighValueAcknowledged(false);
  }
  function onProfile(next: Profile) {
    setRetryTurn(undefined);
    setProfile(next);
    invalidatePreview();
  }
  function onAddresses(next: Address[]) {
    setRetryTurn(undefined);
    setAddresses(next);
    invalidatePreview();
  }
  const profileSummary = useMemo(() => {
    if (!profile) return '';
    const dietLabel =
      profile.diet === 'veg'
        ? 'Vegetarian'
        : profile.diet === 'jain'
          ? 'Jain'
          : profile.diet === 'eggetarian'
            ? 'Eggetarian'
            : 'Non-vegetarian';
    return `${dietLabel} · ₹${profile.budget} · ${profile.allergens.length ? `Avoid ${profile.allergens.join(', ')}` : 'no listed allergens'}`;
  }, [profile]);
  const defaultAddress = addresses.find((address) => address.isDefault);
  const cartCount = cart.items.reduce((sum, item) => sum + item.quantity, 0);
  function applyResult(result: ChatResult, index: number) {
    if (result.conversationId) setConversationId(result.conversationId);
    setMessages((current) => [
      ...current,
      { role: 'assistant', content: result.reply || 'I couldn’t complete that request.' },
    ]);
    setTrace(result.trace ?? []);
    const menu = [...result.trace]
      .reverse()
      .find((step) => step.name === 'search_menu' && step.status === 'success')?.result as
      { dishes?: Dish[] } | undefined;
    const recommendations = result.reply.split('\n').filter((line) => line.startsWith('• ') || line.includes(' - INR '));
    const selected = recommendations.flatMap((line) => {
      const found = menu?.dishes?.filter((d) =>
        line === d.dishName + ' at ' + d.restaurantName + ' - INR ' + d.price ||
        line.startsWith('• ' + d.dishName + ' at ' + d.restaurantName + ' — ₹' + d.price + ','),
      );
      return found?.length === 1 ? found : [];
    });
    const dishes =
      selected.length === recommendations.length && !result.pendingConfirmation ? selected : [];
    setHistory((current) => ({ ...current, [index]: { dishes, steps: result.trace } }));
    setActivity(
      result.state === 'NEEDS_CLARIFICATION'
        ? 'Waiting for your answer'
        : result.pendingConfirmation
          ? 'Order preview ready'
          : result.placedOrder
            ? 'Order placed'
            : 'Turn complete',
    );
    if (result.pendingConfirmation) {
      setPreview(result.pendingConfirmation);
      setSheet(window.matchMedia('(max-width: 800px)').matches);
      setHighValueApproved(false);
      setHighValueAcknowledged(false);
    } else setPreview(undefined);
    const tracked = [...result.trace].reverse().find(t =>
      t.status === 'success' && ['track_order', 'cancel_order'].includes(t.name))?.result;
    if (tracked && typeof tracked === 'object' && 'id' in tracked && 'status' in tracked)
      setOrder(tracked as import('../api/types').Order);
    if (result.placedOrder) {
      setOrder(result.placedOrder);
      setSheet(window.matchMedia('(max-width: 800px)').matches);
      setPreview(undefined);
      setHighValueApproved(false);
      setHighValueAcknowledged(false);
    }
    setRetryTurn(undefined);
  }

  async function runTurn(turn: RetryTurn) {
    if (locked || stream.current) return;
    const controller = new AbortController();
    stream.current = controller;
    setTrace([]);
    setPartial('');
    setBusy(true);
    setChatError('');
    setActivity('Understanding your request');
    setRetryTurn(turn);
    try {
      const finalResult = await streamTurn({
        setReply: text => setPartial(current => current + text),
        signal: controller.signal,
        token,
        turn,
        conversationId,
        setConversationId,
        setActivity,
        setTrace,
        setCart,
      });
      setPartial('');
      applyResult(finalResult, turn.messages.length);
    } catch (error) {
      if (controller.signal.aborted) return;
      setActivity('Turn stopped · safe to retry');
      setChatError(friendlyError(error));
      setRetryTurn(turn);
    } finally {
      if (!controller.signal.aborted) await refreshCart();
      setPartial('');
      stream.current = undefined;
      setBusy(false);
    }
  }

  function sendMessage(content: string, confirmationId?: string) {
    if (locked || stream.current) return;
    const affirmative = /^(yes|yes please|yes, place this order now|yeah|yep|haan|ha|confirm|place it)[.!]?$/i.test(content.trim());
    if (preview && (affirmative || confirmationId) && (expired(preview.expiresAt) || blocked || cartError)) {
      setChatError('Review your current cart again before confirming.');
      return;
    }
    const nextMessages = [...messages, { role: 'user' as const, content }];
    setMessages(nextMessages);
    setDraft('');

    setTrace([]);
    setChatError('');
    if (preview && (affirmative || confirmationId)) {
      if (preview.requiresAdditionalConfirmation && !highValueApproved) {
        setSheet(window.matchMedia('(max-width: 800px)').matches);
        setMessages([
          ...nextMessages,
          {
            role: 'assistant',
            content: 'Approve the total in your cart first, then confirm the order.',
          },
        ]);
        return;
      }
      confirmationId = preview.confirmationId;
    }
    if (!confirmationId) {
      setPreview(undefined);
      setHighValueApproved(false);
      setHighValueAcknowledged(false);
    }
    void runTurn({
      turnId: crypto.randomUUID(),
      messages: nextMessages,
      ...(confirmationId ? { confirmationId } : {}),
    });
  }

  const refreshCart = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await request<Cart>('/api/cart', token, {
        cache: 'no-store', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
      });
      if (!signal?.aborted) setCart(next);
      return next;
    } catch {
      if (!signal?.aborted) setCartError(true);
    }
  }, [token, setCart]);

  const locked = busy || editing || orderActionBusy;
  useEffect(() => {
    if (locked) return;
    const controller = new AbortController();
    let pending = false;
    async function sync() {
      if (document.hidden || pending) return;
      pending = true;
      const next = await refreshCart(controller.signal);
      pending = false;
      if (!controller.signal.aborted && next && (next.version ?? 0) > (cart.version ?? 0)) {
        setPreview(undefined);
        setRetryTurn(undefined);
        setHighValueApproved(false);
        setHighValueAcknowledged(false);
        if (preview) setChatError('Your cart changed. Review the new total before confirming.');
      }
    }
    const timer = window.setInterval(sync, 15000);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('online', sync);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('online', sync);
    };
  }, [locked, refreshCart, cart.version, preview]);
  const blocked = !defaultAddress || defaultAddress.city !== profile?.city;
  async function updateCart(id: string, quantity: number, add = false) {
    if (locked) return;
    setEditing(true);
    setChatError('');
    setPreview(undefined);
    setRetryTurn(undefined);
    try {
      await request('/api/cart/items' + (add ? '' : '/' + encodeURIComponent(id)), token, {
        method: add ? 'POST' : quantity ? 'PATCH' : 'DELETE',
        headers: add ? { 'idempotency-key': crypto.randomUUID() } : {},
        body: quantity ? JSON.stringify({ dishId: id, quantity }) : undefined,
      });
    } catch (error) {
      setChatError(friendlyError(error));
    } finally {
      await refreshCart();
      setEditing(false);
    }
  }
  async function review() {
    if (locked || cartError) return;
    setRetryTurn(undefined);
    if (blocked) {
      openSettings();
      return;
    }
    setEditing(true);
    setChatError('');
    setHighValueApproved(false);
    setHighValueAcknowledged(false);
    try {
      setPreview(
        await request<Preview>('/api/orders/preview', token, { method: 'POST', body: '{}' }),
      );
    } catch (error) {
      setChatError(friendlyError(error));
    } finally {
      setEditing(false);
    }
  }

  async function approveAdditionalConfirmation() {
    if (locked || !preview || expired(preview.expiresAt) || (preview.total > 2000 && !highValueAcknowledged)) return;
    if (!csrfToken) {
      setChatError('Please log in to approve this order from Twiggy.');
      return;
    }
    setPartial('');
    setBusy(true);
    setChatError('');
    try {
      const path = `/api/approvals/${encodeURIComponent(preview.confirmationId)}`;
      const details = await readResponse<{ total: number; confirmationId: string; expiresAt: string }>(
        await fetch(path, { credentials: 'same-origin' }),
      );
      if (details.confirmationId !== preview.confirmationId || expired(details.expiresAt) || details.total !== preview.total)
        throw new Error('The order total changed. Ask Genie to preview the cart again.');
      await readResponse(
        await fetch(path, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
          body: JSON.stringify({
            approved: true,
            acknowledgeOver2000: preview.total > 2000 && highValueAcknowledged,
          }),
        }),
      );
      setHighValueApproved(true);
    } catch (error) {
      setChatError(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }

  return {
    profile,
    newChat,
    addresses,
    showSettings,
    openSettings,
    closeSettings: () => setShowSettings(false),
    onProfile,
    onAddresses,
    sheet,
    setSheet,
    locked,
    defaultAddress,
    chatError,
    retryTurn,
    runTurn,
    chat: {
      profileSummary,
      messages,
      draft,
      setDraft,
      history,
      partial,
      activity,
      busy: busy && !!stream.current,
      trace,
      sendMessage,
    },
    cartControls: { cartCount, cart, preview, order, locked, updateCart, trackingError, retryTracking, cartError, previewExpired },
    checkout: {
      budget: profile.budget,
      defaultAddress,
      openSettings,
      refreshCart: () => {
        setPreview(undefined);
        return refreshCart();
      },
      blocked,
      review,
      highValueApproved,
      highValueAcknowledged,
      setHighValueAcknowledged,
      approveAdditionalConfirmation,
      sendMessage,
      cancelOrder,
    },
  };
}
export type Ordering = ReturnType<typeof useOrdering>;
