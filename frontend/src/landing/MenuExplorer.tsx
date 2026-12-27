import { CuisinePhoto } from './CuisinePhoto';
import { cities, cityCoordinates } from '../shared/options';
import { Icon } from '../shared/Icon';
import { useRef } from 'react';
import {
  distance,
  locateDevice,
  type Point,
  type Fix,
} from '../shared/location';
import { useState } from 'react';
import { restaurants, dishes } from 'virtual:public-menu';
const byRestaurant = new Map(restaurants.map((r) => [r.id, r]));
const menu = dishes.map((d) => ({
  ...d,
  restaurant: byRestaurant.get(d.restaurant_id)!,
}));
const dietNames: Record<string, string> = {
  veg: 'Vegetarian',
  nonveg: 'Non-vegetarian',
  egg: 'Contains egg',
};

export default function MenuExplorer({
  city,
  setCity,
  choose,
  detected,
  locationMessage,
}: {
  detected?: Fix;
  locationMessage: string;
  city: string;
  setCity: (city: string) => void;
  choose: (text: string) => void;
}) {
  const [query, setQuery] = useState(
    () => new URLSearchParams(location.search).get('q') ?? '',
  );
  const [cuisine, setCuisine] = useState('');
  const [diet, setDiet] = useState('');
  const [count, setCount] = useState(6);
  const [manualPoint, setPoint] = useState<Point>();
  const point = manualPoint ?? (detected?.city === city ? detected : undefined);
  const [notice, setNotice] = useState('');
  const [locating, setLocating] = useState(false);
  const [sort, setSort] = useState('distance');
  const [selected, setSelected] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  async function locate() {
    setLocating(true);
    try {
      const fix = await locateDevice();
      setCity(fix.city);
      setPoint(fix);
      setNotice('');
      setCount(6);
      setCuisine('');
      setSort('distance');
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setLocating(false);
    }
  }
  const local = menu.filter((d) => d.restaurant.city === city);
  const cuisines = Array.from(
    new Set(local.map((d) => d.restaurant.cuisine)),
  ).sort();
  const results = local.filter(
    (d) =>
      (!cuisine || d.restaurant.cuisine === cuisine) &&
      (!diet ||
        (diet === 'jain'
          ? d.jain_friendly && d.veg_type === 'veg'
          : d.veg_type === diet)) &&
      [d.name, d.restaurant.name, d.restaurant.cuisine]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  // Group by restaurant so the opening rows show a mix of kitchens.
  const groups = new Map<string, typeof results>();
  for (const dish of results) {
    const group = groups.get(dish.restaurant_id) ?? [];
    group.push(dish);
    groups.set(dish.restaurant_id, group);
  }
  const ordered = Array.from(groups.values())
    .map((items) => {
      const r = items[0].restaurant;
      return {
        ...r,
        items,
        km: distance(point ?? cityCoordinates[city], {
          latitude: r.lat,
          longitude: r.lng,
        }),
        price: Math.min(...items.map((d) => d.price)),
      };
    })
    .sort((a, b) =>
      sort === 'price'
        ? a.price - b.price
        : sort === 'rating'
          ? b.rating - a.rating
          : a.km - b.km,
    );
  const current = ordered.find((r) => r.id === selected);
  function reset() {
    setQuery('');
    setDiet('');
    setCuisine('');
    setCount(6);
  }
  return (
    <>
      <div className="menu-title">
        <h1>{point ? 'Restaurants near you' : 'Restaurants in ' + city}</h1>
        <div className="locate">
          <select
            aria-label="City"
            disabled={locating}
            value={city}
            onChange={(e) => {
              setCity(e.target.value);
              setNotice('');
              setPoint(undefined);
              setCuisine('');
              setCount(6);
            }}
          >
            {cities.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <button className="primary" onClick={locate} disabled={locating}>
            <Icon name="pin" />
            {locating ? 'Locating…' : 'Use my location'}
          </button>
        </div>
      </div>
      <p role="status">
        {notice || locationMessage} Straight-line distances from{' '}
        {point ? 'your location' : city + ' city centre'}. Sign in to check
        availability and delivery time.
      </p>
      <div className="menu-controls">
        <input
          type="search"
          aria-label="Search dishes or restaurants"
          placeholder="Search dishes or restaurants"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCount(6);
          }}
        />
        <select
          aria-label="Cuisine"
          value={cuisine}
          onChange={(e) => {
            setCuisine(e.target.value);
            setCount(6);
          }}
        >
          <option value="">All cuisines</option>
          {cuisines.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <select
          aria-label="Diet"
          value={diet}
          onChange={(e) => {
            setDiet(e.target.value);
            setCount(6);
          }}
        >
          <option value="">All diets</option>
          <option value="veg">Vegetarian</option>
          <option value="jain">Jain-friendly</option>
          <option value="egg">Contains egg</option>
          <option value="nonveg">Non-vegetarian</option>
        </select>
        <select
          aria-label="Sort restaurants"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="distance">Nearest first</option>
          <option value="rating">Highest rated</option>
          <option value="price">Lowest price</option>
        </select>
      </div>
      <div className="menu-count">
        <span role="status">
          {results.length
            ? ordered.length +
              (ordered.length === 1 ? ' restaurant' : ' restaurants') +
              ' · ' +
              results.length +
              (results.length === 1 ? ' matching dish' : ' matching dishes')
            : 'No matching dishes in ' + city}
        </span>
        {(query || diet || cuisine) && (
          <button onClick={reset}>Clear filters</button>
        )}
      </div>
      <p className="photo-note">
        Images show cuisine examples. Actual dishes may vary.
      </p>
      <div className="shops">
        {ordered.slice(0, count).map((r) => (
          <button
            className="shop"
            key={r.id}
            onClick={() => {
              setSelected(r.id);
              dialog.current?.showModal();
            }}
          >
            <CuisinePhoto cuisine={r.cuisine} />
            <div className="row">
              <strong>{r.name}</strong>
              <span aria-label={'Rating ' + r.rating}>
                ★ {r.rating.toFixed(1)}
              </span>
            </div>
            <p>
              {r.km.toFixed(1)} km · From ₹{r.price}
            </p>
            <small>
              {r.items[0].name}
              {r.items.length > 1 ? ' + ' + (r.items.length - 1) + ' more' : ''}
            </small>
          </button>
        ))}
      </div>
      <dialog
        ref={dialog}
        aria-label="Restaurant menu"
        className="restaurant-menu"
      >
        <div className="row">
          <h2>{current?.name}</h2>
          <button
            aria-label="Close menu"
            onClick={() => dialog.current?.close()}
          >
            <Icon name="close" />
          </button>
        </div>
        <p>
          {current?.cuisine} · {current?.items.length}{' '}
          {query || diet ? 'matching ' : ''}dishes
        </p>
        <div className="menu-list">
          {current?.items.map((d) => (
            <article key={d.id}>
              <div className="row">
                <h3>{d.name}</h3>
                <strong>₹{d.price}</strong>
              </div>
              <p>
                {dietNames[d.veg_type] ?? d.veg_type}
                {d.jain_friendly && ' · Jain-friendly'}
              </p>
              <details>
                <summary>Dish details</summary>
                <p>
                  Listed allergens: {d.allergens.join(', ') || 'None listed'}
                </p>
                <p>Prep time: {d.prep_minutes} min</p>
                <button
                  onClick={() =>
                    choose(
                      'Find ' +
                        d.name +
                        ' from ' +
                        d.restaurant.name +
                        ' in ' +
                        city,
                    )
                  }
                >
                  Continue with Genie →
                </button>
              </details>
            </article>
          ))}
        </div>
      </dialog>
      {ordered.length > count && (
        <button className="more" onClick={() => setCount(count + 6)}>
          Show more restaurants ↓
        </button>
      )}
    </>
  );
}
