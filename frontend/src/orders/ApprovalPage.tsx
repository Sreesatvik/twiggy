import { deliveryLabel } from '../shared/format';
﻿import { useState, type FormEvent } from 'react';
import { readResponse } from '../api/http';
import type { Preview } from '../api/types';
import { Brand } from '../shared/Brand';
import './approval.css';
import { expired, useExpired } from './useExpired';

type Review = {
  confirmationId: string;
  total: number;
  snapshot: Pick<Preview, 'address' | 'deliveryEtaMinutes'> & { items: Array<Preview['items'][number] & {dishId:string}> };
  requiresAdditionalConfirmation: boolean;
  requiresHighValueAcknowledgement: boolean;
  expiresAt: string;
};

export function ApprovalPage({ id }: { id: string }) {
  const [review, setReview] = useState<Review>();
  const [csrf, setCsrf] = useState('');
  const [checked, setChecked] = useState(false);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const timedOut = useExpired(review?.expiresAt);
  const path = '/api/approvals/' + encodeURIComponent(id);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || done || (review && expired(review.expiresAt))) return;
    setBusy(true);
    setError('');
    try {
      if (!review) {
        const data = new FormData(event.currentTarget);
        const login = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: data.get('email'),
            password: data.get('password'),
          }),
        });
        if (!login.ok) {
          setError('Sign-in failed. Check your email and password.');
          return;
        }
        const session = await readResponse<{ csrfToken: string }>(login);
        const response = await fetch(path, { cache: 'no-store' });
        if (!response.ok) {
          setError(
            'This preview has expired, was used, or belongs to another account. Ask for a new preview.',
          );
          return;
        }
        const details = await readResponse<Review>(response);
        if (
          details.confirmationId !== id ||
          !details.requiresAdditionalConfirmation
        ) {
          setError('This order does not require approval.');
          return;
        }
        setCsrf(session.csrfToken);
        setReview(details);
        return;
      }
      if (review.requiresHighValueAcknowledgement && !checked) return;
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ approved: true, acknowledgeOver2000: checked }),
      });
      if (!response.ok) {
        setError(
          'Approval failed. Reopen the link to sign in again or request a fresh preview.',
        );
        return;
      }
      setDone(true);
    } catch {
      setError('Unable to reach Twiggy. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="approval-page">
      <Brand />
      {timedOut ? (
        <div role="alert"><h1>Preview expired</h1><p>Ask your assistant for a fresh preview to check the current price and delivery time.</p></div>
      ) : done ? (
        <div role="status">
          <h1>Total approved</h1>
          <p>
            No order has been placed by this page. Return to your assistant to
            confirm placement before the preview expires.
          </p>
        </div>
      ) : (
        <form key={review ? 'review' : 'login'} onSubmit={submit}>
          <h1>{review ? 'Review your order' : 'Sign in to review'}</h1>
          {review ? (
            <>
              <p>
                {deliveryLabel(review.snapshot.address)} ·{' '}
                {review.snapshot.deliveryEtaMinutes} min
              </p>
              {review.snapshot.items.map((item) => (
                <div className="row" key={item.dishId}>
                  <span>
                    {item.quantity} × {item.dishName}
                  </span>
                  <strong>₹{item.lineTotal}</strong>
                </div>
              ))}
              <div className="row">
                <strong>Total</strong>
                <strong>₹{review.total}</strong>
              </div>
              <p>
                Expires {new Date(review.expiresAt).toLocaleString()}. Approval
                allows your assistant to place this order.
              </p>
              {review.requiresHighValueAcknowledgement ? (
                <label>
                  <input
                    type="checkbox"
                    required
                    disabled={busy}
                    checked={checked}
                    onChange={(e) => setChecked(e.target.checked)}
                  />{' '}
                  I understand this order exceeds ₹2,000.
                </label>
              ) : (
                <p>This exceeds your saved budget.</p>
              )}
            </>
          ) : (
            <>
              <p>Use the Twiggy account that requested this order.</p>
              <label>
                Email
                <input
                  type="email"
                  name="email"
                  autoComplete="username"
                  required
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  name="password"
                  autoComplete="current-password"
                  required
                />
              </label>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <button
            className="primary"
            disabled={
              busy || !!(review?.requiresHighValueAcknowledgement && !checked)
            }
          >
            {busy
              ? 'Please wait…'
              : review
                ? 'Approve ₹' + review.total
                : 'Review order'}
          </button>
        </form>
      )}
      <a href="/">Return to Twiggy</a>
    </main>
  );
}
