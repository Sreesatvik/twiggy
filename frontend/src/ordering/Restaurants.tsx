import { restaurants as catalogue } from 'virtual:restaurants';
import { distance, type Fix } from '../shared/location';
const locations = new Map(
  catalogue.map((r) => [r.id, { latitude: r.lat, longitude: r.lng }]),
);
import { useEffect, useState, type ReactNode } from 'react';
import { request, friendlyError } from '../api/http';
import type { Dish } from '../api/types';
import type { useOrdering } from './useOrdering';
import { CuisinePhoto } from '../landing/CuisinePhoto';

type Restaurant = {
  id: string;
  name: string;
  cuisine: string;
  rating: number;
  matchingDishCount: number;
  eta: Dish['eta'];
};
type Props = {
  token: string;
  city: string;
  summary: string;
  origin?: Fix;
  locationMessage: string;
  addressReady: boolean;
  openSettings: () => void;
  controls: ReturnType<typeof useOrdering>['cartControls'];
  error: ReactNode;
};
export function Restaurants({
  token,
  city,
  summary,
  origin,
  locationMessage,
  addressReady,
  openSettings,
  controls,
  error,
}: Props) {
  const [selected, select] = useState<Restaurant>();
  const [query, search] = useState('');
  const [attempt, retry] = useState(0);
  const [data, setData] = useState<{
    restaurants?: Restaurant[];
    dishes?: Dish[];
    failure?: string;
  }>({});
  const { cart, locked, updateCart } = controls;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const path = selected
      ? '/api/menu/search?query=' + encodeURIComponent(selected.name)
      : '/api/restaurants';
    // The search endpoint can return partial name matches. Only show this kitchen.
    request<{
      restaurants?: Restaurant[];
      dishes?: (Dish & { restaurantId: string })[];
    }>(path, token, { signal })
      .then((result) => {
        if (signal.aborted) return;
        setData(
          selected
            ? {
                dishes:
                  result.dishes?.filter(
                    (d) => d.restaurantId === selected.id,
                  ) ?? [],
              }
            : { restaurants: result.restaurants ?? [] },
        );
      })
      .catch((e) => {
        if (!signal.aborted) setData({ failure: friendlyError(e) });
      });
    return () => controller.abort();
  }, [token, selected, attempt]);
  const matches = (value: string) =>
    value.toLowerCase().includes(query.trim().toLowerCase());
  const restaurants = data.restaurants
    ?.filter((r) => matches(r.name + ' ' + r.cuisine))
    .map((r) => {
      const point = locations.get(r.id);
      return {
        ...r,
        km:
          origin?.city === city && point ? distance(origin, point) : undefined,
      };
    });
  if (origin?.city === city)
    restaurants?.sort((a, b) => (a.km ?? Infinity) - (b.km ?? Infinity));
  const dishes = data.dishes?.filter((d) => matches(d.dishName));
  function show(r?: Restaurant) {
    setData({});
    search('');
    select(r);
  }
  return (
    <section className="live-list" key={selected?.id ?? 'all'}>
      {selected && (
        <button className="back-list" onClick={() => show()}>
          ← All restaurants
        </button>
      )}
      <h1>{selected?.name ?? 'Restaurants in ' + city}</h1>
      <p>{summary}</p>
      {locationMessage && <p role="status">{locationMessage}</p>}
      {origin && (
        <p>
          {origin.city !== city
            ? `Your location is in ${origin.city}. Change your profile city to browse there.`
            : addressReady
              ? 'Nearest to your saved address'
              : 'Nearest to your current location. Times use your profile until you save an address.'}
        </p>
      )}
      {!addressReady && (
        <button className="back-list" onClick={openSettings}>
          Set a delivery address in {city} for checkout →
        </button>
      )}
      <input
        type="search"
        value={query}
        onChange={(e) => search(e.target.value)}
        aria-label={
          selected ? 'Search dishes' : 'Search restaurants or cuisines'
        }
        placeholder={
          selected ? 'Search this menu' : 'Search restaurants or cuisines'
        }
      />
      {error}
      {data.failure ? (
        <div role="alert">
          {data.failure}
          <button
            onClick={() => {
              setData({});
              retry(attempt + 1);
            }}
          >
            Retry
          </button>
        </div>
      ) : !restaurants && !dishes ? (
        <p role="status">Checking availability…</p>
      ) : null}
      {restaurants && (
        <>
          <p className="photo-note">
            Cuisine images are illustrative. Times are estimates.
          </p>
          <div className="live-grid">
            {restaurants.map((r) => (
              <button className="shop" key={r.id} onClick={() => show(r)}>
                <CuisinePhoto cuisine={r.cuisine} />
                <span className="row">
                  <strong>{r.name}</strong>
                  <span>★ {r.rating.toFixed(1)}</span>
                </span>
                <small>
                  {r.km !== undefined && r.km.toFixed(1) + ' km · '}
                  {r.eta.totalMinutes} min · {r.matchingDishCount} matching
                  dishes
                </small>
              </button>
            ))}
          </div>
          {!restaurants.length && (
            <p>
              {query
                ? 'No restaurants match this search.'
                : 'No open restaurants match your food preferences right now.'}
            </p>
          )}
        </>
      )}
      {dishes && (
        <>
          {!dishes.length && (
            <p>
              {query
                ? 'No dishes match this search.'
                : 'No matching dishes available. The restaurant may have closed.'}
            </p>
          )}
          {dishes.map((d) => {
            const quantity =
              cart.items.find((i) => i.dishId === d.dishId)?.quantity ?? 0;
            return (
              <article className="row" key={d.dishId}>
                <div>
                  <h3>{d.dishName}</h3>
                  <p>
                    ₹{d.price} · {d.eta.totalMinutes} min
                  </p>
                  <small>
                    {d.vegType === 'veg'
                      ? 'Vegetarian'
                      : d.vegType === 'egg'
                        ? 'Contains egg'
                        : 'Non-vegetarian'}
                    {d.jainFriendly ? ' · Jain-friendly' : ''}
                  </small>
                </div>
                <button
                  className="primary"
                  disabled={locked || quantity >= 20}
                  aria-label={'Add ' + d.dishName}
                  onClick={() => void updateCart(d.dishId, 1, true)}
                >
                  {quantity ? quantity + ' in cart · +1' : '+ Add'}
                </button>
              </article>
            );
          })}
        </>
      )}
    </section>
  );
}
