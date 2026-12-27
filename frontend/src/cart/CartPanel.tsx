import { deliveryLabel, shortTime } from '../shared/format';
import type { Ordering } from '../ordering/useOrdering';
import { stages as timeline, statusLabels } from '../orders/useOrder';

export function CartPanel({ cartControls, checkout }: Pick<Ordering, 'cartControls' | 'checkout'>) {
  const { trackingError, retryTracking, cartError, previewExpired, cartCount, cart, preview, order, locked, updateCart } = cartControls;
  const {
    budget,
    defaultAddress,
    openSettings,
    refreshCart,
    blocked,
    review,
    highValueApproved,
    highValueAcknowledged,
    setHighValueAcknowledged,
    approveAdditionalConfirmation,
    sendMessage,
    cancelOrder,
  } = checkout;
  return (
    <>
      <h2>{preview ? 'Review order' : order && !cartCount ? 'Your order' : 'Your cart'}</h2>
      {cartError && <p role="alert">Cart updates paused. <button disabled={locked} onClick={() => void refreshCart()}>Refresh cart</button></p>}
      {!cartCount && !order && !cartError && <p className="empty-cart">Your cart is empty.</p>}
      {!preview && cartCount > 0 && (
        <div className="row destination">
          <span>
            {defaultAddress
              ? deliveryLabel(defaultAddress)
              : 'No delivery address'}
          </span>
          <button disabled={locked} onClick={openSettings}>
            Edit
          </button>
        </div>
      )}
      {!preview &&
        cart.items.map((item) => (
          <article className="line" key={item.id}>
            <small>{item.dish.restaurant?.name}</small>
            <div className="row">
              <strong>{item.dish.name}</strong>
              <strong>₹{item.quantity * item.priceEach}</strong>
            </div>
            <div className="qty">
              <button
                disabled={locked}
                aria-label={'Decrease ' + item.dish.name}
                onClick={() => void updateCart(item.dishId, item.quantity - 1)}
              >
                −
              </button>
              {item.quantity}
              <button
                disabled={locked || item.quantity >= 20}
                aria-label={'Increase ' + item.dish.name}
                onClick={() => void updateCart(item.dishId, item.quantity + 1)}
              >
                +
              </button>
              <button disabled={locked} onClick={() => void updateCart(item.dishId, 0)}>
                Remove
              </button>
            </div>
          </article>
        ))}
      {cart.items.length > 0 && !preview && (
        <>
          <div className="row total">
            Subtotal <strong key={cart.subtotal}>₹{cart.subtotal}</strong>
          </div>
          <div className="budget">
            <progress
              value={Math.min(budget, cart.subtotal)}
              max={budget || 1}
              aria-label="Budget used"
            />
            <small>
              ₹{budget} budget · ₹{Math.abs(budget - cart.subtotal)}{' '}
              {cart.subtotal > budget ? 'over budget' : 'left'}
            </small>
          </div>
          <button className="primary" disabled={locked || cartError} onClick={() => void review()}>
            {blocked ? 'Set delivery address' : 'Review order →'}
          </button>
        </>
      )}
      {preview && previewExpired && (
        <div role="alert" className="preview-card">
          <p>This preview expired. Check the current total and delivery time again.</p>
          <button className="primary" disabled={locked || cartError} onClick={() => void review()}>Review again</button>
          <button disabled={locked} onClick={() => void refreshCart()}>Edit cart</button>
        </div>
      )}
      {preview && !previewExpired && (
        <div className="preview-card">
          <div className="preview-heading">
            <div>
              <strong>Awaiting confirmation</strong>
              <small>Valid until {shortTime(preview.expiresAt)}</small>
            </div>
            <button disabled={locked} onClick={() => void refreshCart()}>Edit cart</button>
          </div>
          <div className="preview-items">
            {preview.items.map((item, index) => (
              <div key={`${item.dishName}-${index}`}>
                <span>
                  {item.quantity} × {item.dishName}
                </span>
                <strong>₹{item.lineTotal}</strong>
              </div>
            ))}
          </div>
          <div className="preview-facts">
            <span>
              Estimated delivery<strong>{preview.deliveryEtaMinutes} min</strong>
            </span>
            <span>
              Total<strong>₹{preview.total}</strong>
            </span>
          </div>
          <p>
            Deliver to{' '}
            <strong>
              {deliveryLabel(preview.address)}
            </strong>
          </p>
          {highValueApproved && <p role="status">Total approved</p>}
          {blocked && (
            <p className="approval-note">Add a delivery address before confirming this order.</p>
          )}
          {preview.requiresAdditionalConfirmation && !highValueApproved && (
            <div className="approval-box">
              <div className="approval-shield">!</div>
              <div>
                <strong>Extra approval needed</strong>
                <p>
                  {preview.total > 2000
                    ? 'This order exceeds ₹2,000.'
                    : 'This exceeds your ₹' + budget + ' budget.'}{' '}
                  Approve it here in Twiggy before ordering.
                </p>
              </div>
              {preview.total > 2000 && (
                <label className="acknowledgement">
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={highValueAcknowledged}
                    onChange={(event) => setHighValueAcknowledged(event.target.checked)}
                  />{' '}
                  I understand the total is above ₹2,000.
                </label>
              )}
              <button
                className="button button-secondary full-width"
                onClick={() => void approveAdditionalConfirmation()}
                disabled={locked || cartError || blocked || (preview.total > 2000 && !highValueAcknowledged)}
              >
                Approve in Twiggy <span>→</span>
              </button>
            </div>
          )}
          {(!preview.requiresAdditionalConfirmation || highValueApproved) && (
            <button
              className="button button-primary full-width place-order"
              onClick={() => sendMessage('Yes, place this order now.', preview.confirmationId)}
              disabled={locked || cartError || blocked}
            >
              Confirm order · ₹{preview.total}
            </button>
          )}
        </div>
      )}

      {order && (
        <section aria-live="polite">
          <h3>
            Order #{order.id.slice(-7)} · ₹{order.total}
          </h3>
          <div className="preview-items">
            {order.items.map(item => (
              <div key={item.dishId}>
                <span>{item.quantity} &times; {item.dishName}</span>
                <strong>&#8377;{item.lineTotal}</strong>
              </div>
            ))}
          </div>
          {!['CANCELLED', 'DELIVERED'].includes(order.status) &&
            <small>Estimated at checkout &middot; {order.deliveryEtaMin} min</small>}
          {trackingError && <p role="alert">Showing the last known status. <button onClick={retryTracking}>Retry tracking</button></p>}
          {order.status === 'CANCELLED' ? (
            <p>Cancelled</p>
          ) : (
            <ol className="timeline">
              {timeline.map((status, i) => {
                const at = order.events.find(event => event.to === status)?.createdAt;
                return (
                  <li key={status} aria-current={status === order.status ? 'step' : undefined}>
                    <span>{i <= timeline.indexOf(order.status) ? '\u2713 ' : '\u25cb '}{statusLabels[status]}</span>
                    {at && <time dateTime={at}>{shortTime(at)}</time>}
                  </li>
                );
              })}
            </ol>
          )}
          {['PLACED', 'ACCEPTED'].includes(order.status) && (
            <button className="cancel-order" disabled={locked} onClick={() => void cancelOrder()}>
              Cancel order
            </button>
          )}
        </section>
      )}
    </>
  );
}
