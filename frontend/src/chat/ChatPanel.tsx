import { useEffect, useRef, type ReactNode } from 'react';
import { statusLabels } from '../orders/useOrder';
import { Icon } from '../shared/Icon';
import { ChatComposer } from './ChatComposer';
import type { Trace } from '../api/types';
import type { Ordering } from '../ordering/useOrdering';
function toolSummary(item: Trace): string {
  const args = item.arguments ?? {};
  if (typeof args.query === 'string') return `“${args.query}”`;
  if (typeof (args.dish_id ?? args.dishId) === 'string') return `Quantity ${String(args.quantity ?? 1)}`;
  if (typeof args.order_id === 'string') return 'Order #' + args.order_id.slice(-7);
  if (typeof args.orderId === 'string') return `Order …${args.orderId.slice(-7)}`;
  if (typeof (args.confirmation_id ?? args.confirmationId) === 'string') return 'Checking saved order preview';
  return '';
}

export function ChatPanel({
  chat,
  cartControls,
  setSheet,
  errorBox,
}: Pick<Ordering, 'chat' | 'cartControls' | 'setSheet'> & { errorBox: ReactNode }) {
  const { profileSummary, messages, history, activity, busy, trace } = chat;
  const { cartCount, cart, preview, order, locked, updateCart } = cartControls;
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const thread = scroll.current;
    if (thread)
      thread.scrollTop =
        thread.lastElementChild instanceof HTMLElement ? thread.lastElementChild.offsetTop - 48 : 0;
  }, [messages, activity, chat.partial]);
  function steps(items: Trace[]) {
    return items.length ? (
      <details>
        <summary>
          {items.length} tool {items.length === 1 ? 'call' : 'calls'}
        </summary>
        {items.map((t, i) => (
          <p key={i}>
            {t.name.replaceAll('_', ' ')} {toolSummary(t)} · {t.status}
          </p>
        ))}
      </details>
    ) : null;
  }
  return (
    <section className={'chat' + (!messages.length ? ' empty' : '')}>
      {messages.length > 0 ? (
        <div className="thread" ref={scroll} aria-live="polite">
          {messages.map((message, index) => {
            const result = history[index];
            if (message.role === 'user')
              return (
                <div key={index} className="user">
                  {message.content}
                </div>
              );
            return (
              <section className="assistant" key={index}>
                {result?.dishes.length
                  ? result.dishes.map((d) => {
                      const item = cart.items.find((row) => row.dishId === d.dishId);
                      return (
                        <article className="dish" key={d.dishId}>
                          <small>{d.restaurantName}</small>
                          <div className="row">
                            <h3>{d.dishName}</h3>
                            <strong>₹{d.price}</strong>
                          </div>
                          <div className="row">
                            <div className="facts">
                              <span>
                                {d.vegType === 'veg'
                                  ? 'Vegetarian'
                                  : d.vegType === 'egg'
                                    ? 'Contains egg'
                                    : 'Non-vegetarian'}
                                {d.jainFriendly ? ' · Jain-friendly' : ''}
                              </span>
                              <span>
                                <Icon name="clock" />
                                {d.eta.totalMinutes} min
                              </span>
                            </div>
                            {item ? (
                              <div className="qty">
                                <button
                                  aria-label={'Decrease ' + d.dishName}
                                  disabled={locked}
                                  onClick={() => void updateCart(d.dishId, item.quantity - 1)}
                                >
                                  −
                                </button>
                                {item.quantity}
                                <button
                                  aria-label={'Increase ' + d.dishName}
                                  disabled={locked || item.quantity >= 20}
                                  onClick={() => void updateCart(d.dishId, item.quantity + 1)}
                                >
                                  +
                                </button>
                              </div>
                            ) : (
                              <button
                                className="add"
                                disabled={locked}
                                onClick={() => void updateCart(d.dishId, 1, true)}
                              >
                                + Add
                              </button>
                            )}
                          </div>
                        </article>
                      );
                    })
                  : message.content}
                {result && steps(result.steps)}
              </section>
            );
          })}
          {busy && (
            <div role="status">
              {chat.partial || activity + '\u2026'}{steps(trace)}
            </div>
          )}
        </div>
      ) : (
        <div className="welcome">
          <svg
            aria-hidden="true"
            viewBox="0 0 100 76"
            width="90"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
          >
            <path d="M14 39h72q-6 28-36 28T14 39Z" fill="#ffdfb5" />
            <path d="M35 70h30M17 47h66M23 37q5-13 16-8 10-16 23-2 11-2 15 10M65 32 91 6M72 34 97 15M40 19C34 12 44 10 39 4M52 17c-5-6 4-8 0-13" />
          </svg>
          <h1>
            What are you <em>craving?</em>
          </h1>
        </div>
      )}
      {order && (
        <div className="order-update" role="status">
          <strong>#{order.id.slice(-7)} &middot; {statusLabels[order.status]}</strong>
          {cartControls.trackingError && <button onClick={cartControls.retryTracking}>Retry tracking</button>}
        </div>
      )}
      {errorBox}
      {(cartCount > 0 || order) && (
        <button className="cartbar" onClick={() => setSheet(true)}>
          {cartCount
            ? (preview ? 'Review order' : 'View cart') + ' · ₹' + cart.subtotal
            : order && ['DELIVERED','CANCELLED'].includes(order.status) ? 'Order details' : 'Track order'}
        </button>
      )}
      <ChatComposer chat={chat} locked={locked} />
      <div className="rules">
        <Icon name="leaf" />
        {profileSummary}
      </div>
    </section>
  );
}
