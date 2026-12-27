import { useDeviceLocation } from '../shared/location';
import { Restaurants } from './Restaurants';
import { Icon } from '../shared/Icon';
import { useState, useRef, useEffect } from 'react';
import { Brand } from '../shared/Brand';
import { ProfileDialog } from '../profile/ProfileDialog';
import { ChatPanel } from '../chat/ChatPanel';
import { CartPanel } from '../cart/CartPanel';
import { useOrdering } from './useOrdering';
import type { Session } from '../api/types';
type Props = { session: Session; initialDraft: string; onLogout: () => void };
export function Workspace({ session, initialDraft, onLogout }: Props) {
  const { csrfToken, token } = session;
  const {
    profile,
    newChat,
    addresses,
    showSettings,
    openSettings,
    closeSettings,
    onProfile,
    onAddresses,
    sheet,
    setSheet,
    locked,
    defaultAddress,
    chatError,
    retryTurn,
    runTurn,
    chat,
    cartControls,
    checkout,
  } = useOrdering(session, initialDraft);
  const { fix, message } = useDeviceLocation(!defaultAddress);
  const [browse, setBrowse] = useState(false);
  const [food, setFood] = useState(false);
  const sheetDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (sheet) sheetDialog.current?.showModal();
    else sheetDialog.current?.close();
  }, [sheet]);
  useEffect(() => {
    const desktop = matchMedia('(min-width: 801px)');
    const resize = () => {
      if (desktop.matches) {
        if (sheet) setShowCart(true);
        setSheet(false);
        drawer.current?.close();
      }
    };
    desktop.addEventListener('change', resize);
    return () => desktop.removeEventListener('change', resize);
  }, [sheet, setSheet]);
  async function signOut() {
    if (csrfToken) {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          'x-csrf-token': csrfToken,
        },
        body: '{}',
      }).catch(() => undefined);
    }
    onLogout();
  }
  const errorBox = chatError && (
    <div role="alert" className="form-error">
      {chatError}{' '}
      {retryTurn && (
        <button disabled={locked} onClick={() => void runTurn(retryTurn)}>
          Retry same turn
        </button>
      )}
    </div>
  );
  const receipt = <CartPanel cartControls={cartControls} checkout={checkout} />;
  const [expanded, setExpanded] = useState(false);
  const [showCart, setShowCart] = useState(session.cart.items.length > 0);
  const drawer = useRef<HTMLDialogElement>(null);
  const { cartCount, preview, order } = cartControls;
  useEffect(() => {
    if (cartCount || preview || order) setShowCart(true);
  }, [cartCount, preview, order?.id]);
  function toggleCart() {
    if (matchMedia('(max-width:800px)').matches) setSheet(true);
    else setShowCart(!showCart);
  }
  const nav = (
    <nav aria-label="Account and chat">
      <button
        title="New chat"
        aria-label="New chat"
        disabled={locked}
        onClick={() => {
          drawer.current?.close();
          setBrowse(false);
          newChat();
        }}
      >
        <Icon name="new" />
        <span>New chat</span>
      </button>
      <button
        title="Profile and preferences"
        aria-label="Profile and preferences"
        disabled={locked}
        onClick={() => {
          drawer.current?.close();
          setFood(true);
          openSettings();
        }}
      >
        <Icon name="user" />
        <span>Preferences</span>
      </button>
      <button
        title="Sign out"
        aria-label="Sign out"
        disabled={locked}
        onClick={() => void signOut()}
      >
        <Icon name="exit" />
        <span>Sign out</span>
      </button>
    </nav>
  );
  return (
    <main className="app-shell">
      <header>
        <button
          aria-label="Toggle navigation"
          onClick={() =>
            matchMedia('(max-width:800px)').matches
              ? drawer.current?.showModal()
              : setExpanded(!expanded)
          }
        >
          <Icon name="menu" />
        </button>
        <Brand />
        <div className="view-switch">
          <button aria-pressed={!browse} onClick={() => setBrowse(false)}>
            Chat
          </button>
          <button aria-pressed={browse} onClick={() => setBrowse(true)}>
            Restaurants
          </button>
        </div>
        <button
          className="delivery"
          disabled={locked}
          onClick={() => openSettings()}
        >
          <Icon name="pin" />
          <span>
            {defaultAddress ? (
              <>
                <span className="address-label">{defaultAddress.label} · </span>
                {defaultAddress.city}
              </>
            ) : (
              'Add address'
            )}
          </span>
        </button>
        <button
          className="basket"
          aria-label={'Cart, ' + cartCount + ' items'}
          onClick={toggleCart}
        >
          <Icon name="bag" />
          <span>Cart</span>
          {cartCount > 0 && <b>{cartCount}</b>}
        </button>
      </header>
      <dialog className="navigation" ref={drawer} aria-label="Navigation">
        <button
          aria-label="Close navigation"
          onClick={() => drawer.current?.close()}
        >
          <Icon name="close" />
        </button>
        {nav}
      </dialog>
      <div className={'workspace' + (expanded ? ' expanded' : '')}>
        {nav}
        {browse ? (
          <Restaurants
            key={JSON.stringify([profile, defaultAddress])}
            token={token}
            city={profile.city}
            origin={defaultAddress ?? fix}
            locationMessage={defaultAddress ? '' : message}
            summary={chat.profileSummary}
            controls={cartControls}
            addressReady={defaultAddress?.city === profile.city}
            openSettings={openSettings}
            error={sheet ? null : errorBox}
          />
        ) : (
          <ChatPanel
            chat={chat}
            cartControls={cartControls}
            setSheet={setSheet}
            errorBox={
              showCart &&
              !retryTurn &&
              !sheet &&
              !matchMedia('(max-width:800px)').matches
                ? null
                : errorBox
            }
          />
        )}
        {showCart && (
          <aside aria-label="Cart">
            <button
              className="dismiss"
              aria-label="Close cart"
              onClick={toggleCart}
            >
              <Icon name="close" />
            </button>
            {receipt}
            {chatError && !retryTurn && errorBox}
          </aside>
        )}
      </div>
      {sheet && (
        <dialog
          className="sheet"
          aria-label="Your cart"
          ref={sheetDialog}
          onCancel={() => setSheet(false)}
        >
          <button aria-label="Close cart" onClick={() => setSheet(false)}>
            <Icon name="close" />
          </button>
          {errorBox}
          {receipt}
        </dialog>
      )}
      {showSettings && (
        <ProfileDialog
          token={token}
          profile={profile}
          addresses={addresses}
          initialSection={food ? 'food' : 'addresses'}
          onClose={() => {
            setFood(false);
            closeSettings();
          }}
          onProfile={onProfile}
          onAddresses={onAddresses}
        />
      )}
    </main>
  );
}
