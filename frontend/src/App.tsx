import { ApprovalPage } from './orders/ApprovalPage';
import { useEffect, useState } from 'react';
import { LandingPage } from './landing/LandingPage';
import { AuthPage } from './auth/AuthPage';
import { Workspace } from './ordering/Workspace';
import { readResponse, request } from './api/http';
import type { Session, Profile, Cart, Address } from './api/types';

export default function App() {
  const [page, setPage] = useState<'home' | 'signup' | 'login'>('home');
  const [draft, setDraft] = useState('');
  const [city, setCity] = useState('Bengaluru');
  const [session, setSession] = useState<Session>();
  const approval = /^\/approve\/([a-zA-Z0-9_-]{1,128})$/.exec(location.pathname);
  const [restoring, setRestoring] = useState(() => {
    try { return !approval && !!sessionStorage.getItem('twiggy.workspace'); }
    catch { return false; }
  });
  const [restoreError, setRestoreError] = useState(false);
  function forget() {
    try { sessionStorage.removeItem('twiggy.workspace'); } catch { /* unavailable */ }
    setSession(undefined);
    setRestoreError(false);
    setRestoring(false);
  }
  useEffect(() => {
    if (!restoring) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    async function restore() {
      try {
        const { csrfToken, conversationId } = JSON.parse(sessionStorage.getItem('twiggy.workspace') ?? '{}');
        const response = await fetch('/api/auth/restore', {
          method: 'POST', signal, cache: 'no-store',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
          body: JSON.stringify({ conversationId }),
        });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) return forget();
        const saved = await readResponse<Pick<Session, 'token' | 'messages' | 'conversationId' | 'order'>>(response);
        const [user, locations, cart] = await Promise.all([
          request<{ profile: Profile }>('/api/profile', saved.token, {signal}),
          request<{ addresses: Address[] }>('/api/addresses', saved.token, {signal}),
          request<Cart>('/api/cart', saved.token, {signal}),
        ]);
        if (!controller.signal.aborted) setSession({ ...saved, csrfToken, profile: user.profile, addresses: locations.addresses, cart });
      } catch {
        if (!controller.signal.aborted) setRestoreError(true);
      } finally {
        if (!controller.signal.aborted) setRestoring(false);
      }
    }
    void restore();
    return () => controller.abort();
  }, [restoring]);
  if (restoring) return <main className="approval-page" role="status">Opening your workspace...</main>;
  if (restoreError) return <main className="approval-page">
    <p role="alert">Could not reconnect to Twiggy.</p>
    <button className="primary" onClick={() => { setRestoreError(false); setRestoring(true); }}>Retry</button>
    <button onClick={forget}>Return to sign in</button>
  </main>;
  if (approval) return <ApprovalPage id={approval[1]} />;
  if (session)
    return (
      <Workspace
        session={session}
        initialDraft={draft}
        onLogout={() => {
          forget();
          setDraft('');
          setPage('home');
        }}
      />
    );
  if (page === 'home')
    return (
      <LandingPage
        city={city}
        setCity={setCity}
        draft={draft}
        setDraft={setDraft}
        enter={(mode) => {
          setPage(mode);
          window.scrollTo(0, 0);
        }}
      />
    );
  return (
    <AuthPage
      initialCity={city}
      draft={draft}
      initialMode={page}
      onBack={() => setPage('home')}
      onLogin={setSession}
    />
  );
}
