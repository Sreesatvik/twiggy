import { useDeviceLocation } from '../shared/location';
import { CuisinePhoto } from './CuisinePhoto';
import { Brand } from '../shared/Brand';

import { lazy, Suspense, useState, useEffect, type MouseEvent } from 'react';
const MenuExplorer = lazy(() => import('./MenuExplorer'));
import { Thali } from './Thali';
import { cities } from '../shared/options';
import { restaurants } from 'virtual:restaurants';
import './home.css';
type Props = {
  city: string;
  setCity: (city: string) => void;
  draft: string;
  setDraft: (value: string) => void;
  enter: (mode: 'login' | 'signup') => void;
};
export function LandingPage({ city, setCity, draft, setDraft, enter }: Props) {
  const [manual, setManual] = useState(() =>
    cities.includes(new URLSearchParams(location.search).get('city') ?? ''),
  );
  const { fix, message } = useDeviceLocation(!manual);
  useEffect(() => {
    if (fix && !manual) setCity(fix.city);
  }, [fix, manual, setCity]);
  function chooseCity(value: string) {
    setManual(true);
    setCity(value);
    if (location.pathname === '/restaurants')
      history.replaceState(
        null,
        '',
        '/restaurants?city=' + encodeURIComponent(value),
      );
  }
  const [browse, setBrowse] = useState(location.pathname === '/restaurants');
  useEffect(() => {
    function sync() {
      setBrowse(location.pathname === '/restaurants');
    }
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  useEffect(() => {
    const target = new URLSearchParams(location.search).get('city');
    if (browse && manual && target && cities.includes(target)) {
      setManual(true);
      setCity(target);
    }
  }, [browse, setCity]);
  const link = browse ? '/' : '/restaurants?city=' + encodeURIComponent(city);
  function navigate(e: MouseEvent<HTMLAnchorElement>) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    history.pushState(null, '', e.currentTarget.href);
    setBrowse(!browse);
    window.scrollTo(0, 0);
  }
  return (
    <main className={browse ? 'browse' : 'landing'}>
      {browse ? (
        <header>
          <Brand />
          <a href={link} onClick={navigate}>
            {browse ? 'Home' : 'Restaurants'}
          </a>
          <button onClick={() => enter('login')}>Log in</button>
          <button className="primary" onClick={() => enter('signup')}>
            Sign up
          </button>
        </header>
      ) : (
        <header className="site-nav">
          <a href="#top" aria-label="Twiggy Genie home">
            <Brand />
          </a>
          <nav aria-label="Explore Twiggy">
            <a href="#restaurants">Restaurants</a>
            <a href="#guide">How it works</a>
            <a href="#genie">Ask Genie</a>
            <a href="#questions">FAQ</a>
          </nav>
          <div>
            <button onClick={() => enter('login')}>Log in</button>
            <button className="primary" onClick={() => enter('signup')}>
              Sign up
            </button>
          </div>
        </header>
      )}
      {browse ? (
        <section id="explore">
          <a className="return" href="/" onClick={navigate}>
            ← Home
          </a>
          <Suspense fallback={<p role="status">Loading restaurants…</p>}>
            <MenuExplorer
              city={city}
              setCity={chooseCity}
              detected={manual ? undefined : fix}
              locationMessage={manual ? '' : message}
              choose={(text) => {
                setDraft(text);
                enter('signup');
              }}
            />
          </Suspense>
        </section>
      ) : (
        <>
          <section className="cover" id="top">
            <div>
              <h1>
                Big cravings.
                <br />
                <em>Small talk.</em>
              </h1>
              <p>Find a restaurant nearby or order in a single chat.</p>
              <div className="home-actions">
                <a className="primary" href={link} onClick={navigate}>
                  Find restaurants →
                </a>
                <a href="#genie">Ask Genie ↓</a>
              </div>
            </div>
            <div className="plate">
              <Thali />
            </div>
          </section>
          <section id="restaurants" className="city-board">
            <div className="chapter">
              <h2>
                A taste of <em>{city}.</em>
              </h2>
              <div
                className="city-tabs"
                role="group"
                aria-label="Browse by city"
              >
                {cities.map((c) => (
                  <button
                    key={c}
                    aria-pressed={city === c}
                    onClick={() => chooseCity(c)}
                  >
                    {c}
                  </button>
                ))}
              </div>
              <p className="photo-note">
                Images show cuisine examples. Actual dishes may vary.
              </p>
              <div className="local-picks">
                {restaurants
                  .filter((r) => r.city === city)
                  .sort((a, b) => b.rating - a.rating)
                  .slice(0, 3)
                  .map((r) => (
                    <a
                      key={r.id}
                      href={link + '&q=' + encodeURIComponent(r.name)}
                      onClick={navigate}
                    >
                      <CuisinePhoto cuisine={r.cuisine} />
                      <strong>{r.name} ↗</strong>
                      <small>Rating {r.rating.toFixed(1)} / 5</small>
                    </a>
                  ))}
              </div>
              <a className="all-local" href={link} onClick={navigate}>
                All restaurants in {city} →
              </a>
            </div>
          </section>
          <section id="guide" className="chapter split">
            <h2>
              From chat
              <br /> to <em>checkout.</em>
            </h2>
            <ol>
              <li>
                <h3>Tell Genie what you want</h3>
                <p>
                  Name a dish or give a budget and a delivery time. Genie checks
                  your saved diet and allergens.
                </p>
              </li>
              <li>
                <h3>Change your mind</h3>
                <p>
                  Swap a dish or change a quantity in chat. Your cart updates as
                  you go.
                </p>
              </li>
              <li>
                <h3>Give the final yes</h3>
                <p>
                  Check the total, address and ETA. After you confirm, follow
                  your demo order from the kitchen to your door.
                </p>
              </li>
            </ol>
          </section>
          <section id="genie">
            <div className="story">
              <h2>
                “Something spicy.
                <br />
                Under ₹300.
                <br />
                <em>No peanuts.”</em>
              </h2>
              <div>
                <h3>Say it your way.</h3>
                <p>
                  Genie checks your saved food rules. You review the total and
                  delivery time before you confirm.
                </p>
                <form
                  className="ask"
                  onSubmit={(e) => {
                    e.preventDefault();
                    enter('signup');
                  }}
                >
                  <input
                    aria-label="Message Genie"
                    placeholder="What are you craving?"
                    maxLength={1000}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                  />
                  <button className="primary">Continue →</button>
                </form>
              </div>
            </div>
          </section>
          <section className="chapter split" id="questions">
            <h2>
              Before you <em>order.</em>
            </h2>
            <div>
              {[
                [
                  'Can I browse without signing up?',
                  'Yes. Pick a city to see menus and prices. Sign in to check delivery times and build your cart.',
                ],
                [
                  'Can I mix restaurants?',
                  'Each cart belongs to one restaurant. Clear your cart before switching kitchens.',
                ],
                [
                  'What happens if I go over budget?',
                  'You’ll need to approve the extra spend in Twiggy. Orders above ₹2,000 also require extra approval.',
                ],
                [
                  'Will food arrive at my door?',
                  'No. Twiggy is a demo. You can follow a simulated delivery without a real purchase.',
                ],
              ].map(([q, a]) => (
                <details key={q}>
                  <summary>{q}</summary>
                  <p>{a}</p>
                </details>
              ))}
            </div>
          </section>
          <footer>
            <Brand />
            <span>Demo orders · Simulated delivery</span>
            <a href={link} onClick={navigate}>
              Browse restaurants →
            </a>
          </footer>
        </>
      )}
    </main>
  );
}
