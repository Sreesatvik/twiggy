import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { prisma } from './client.js';

type RestaurantRow = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
};

type DishRow = {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
};

function parseOpenHours(value: string): { opensAt: string; closesAt: string } | undefined {
  const match = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(value);
  if (!match) return undefined;
  const validTime = (time: string) => {
    const [hour, minute] = time.split(':').map(Number);
    return hour <= 23 && minute <= 59;
  };
  if (!validTime(match[1]) || !validTime(match[2])) return undefined;
  return { opensAt: match[1], closesAt: match[2] };
}

function allergenCode(value: string): string {
  return value.toLocaleLowerCase().trim().replace(/[^a-z0-9]/g, '').replace(/s$/, '');
}

async function readJson<T>(name: string): Promise<T> {
  const path = resolve(process.cwd(), 'data', name);
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

async function main(): Promise<void> {
  const restaurants = await readJson<RestaurantRow[]>('restaurants.json');
  const dishes = await readJson<DishRow[]>('dishes.json');

  if (restaurants.length !== 120 || dishes.length !== 3000) {
    throw new Error(`Unexpected dataset counts: ${restaurants.length} restaurants, ${dishes.length} dishes`);
  }

  const restaurantIds = new Set(restaurants.map((r) => r.id));
  const orphanDishes = dishes.filter((dish) => !restaurantIds.has(dish.restaurant_id));
  if (orphanDishes.length) throw new Error(`Dataset has ${orphanDishes.length} dishes with unknown restaurant IDs`);
  const invalidAllergenRows = dishes.filter((dish) => !Array.isArray(dish.allergens) || dish.allergens.some((value) => typeof value !== 'string'));
  if (invalidAllergenRows.length) throw new Error(`Dataset has ${invalidAllergenRows.length} dishes with missing or malformed allergen lists; refusing to infer safety`);

  for (const row of restaurants) {
    const hours = parseOpenHours(row.open_hours);
    if (!hours) throw new Error(`Invalid open_hours for restaurant ${row.id}: ${row.open_hours}`);
    await prisma.orm.public.Restaurant.upsert({
      create: {
        id: row.id,
        name: row.name,
        city: row.city,
        cuisine: row.cuisine,
        description: row.description,
        latitude: row.lat,
        longitude: row.lng,
        rating: row.rating,
        openHours: row.open_hours,
        isOpen: row.is_open,
        priceBand: row.price_band,
      },
      update: {
        name: row.name,
        city: row.city,
        cuisine: row.cuisine,
        description: row.description,
        latitude: row.lat,
        longitude: row.lng,
        rating: row.rating,
        openHours: row.open_hours,
        isOpen: row.is_open,
        priceBand: row.price_band,
      },
      conflictOn: ['id'],
    });
    for (let weekday = 0; weekday < 7; weekday += 1) {
      await prisma.orm.public.RestaurantHour.upsert({
        create: { restaurantId: row.id, weekday, ...hours },
        update: hours,
        conflictOn: ['restaurantId', 'weekday'],
      });
    }
  }

  const batchSize = 500;
  const allergenLabels = new Map<string, string>();
  for (const dish of dishes) {
    for (const label of dish.allergens) {
      const code = allergenCode(label);
      if (code) allergenLabels.set(code, label.trim());
    }
  }
  await prisma.orm.public.AllergenCatalogue.createAll(
    [...allergenLabels].map(([code, label]) => ({ code, label })),
    { onConflict: 'skip', conflictOn: ['code'] },
  );

  for (let start = 0; start < dishes.length; start += batchSize) {
    const batch = dishes.slice(start, start + batchSize);
    await prisma.orm.public.Dish.createAll(
      batch.map((row) => ({
        id: row.id,
        restaurantId: row.restaurant_id,
        name: row.name,
        vegType: row.veg_type,
        jainFriendly: row.jain_friendly,
        spiceLevel: row.spice_level,
        allergens: row.allergens,
        price: row.price,
        prepMinutes: row.prep_minutes,
        rating: row.rating,
      })),
      { onConflict: 'skip', conflictOn: ['id'] },
    );
    const facts = batch.flatMap((row) => {
      const presentCodes = new Set(row.allergens.map(allergenCode).filter(Boolean));
      return [...allergenLabels.keys()].map((code) => ({
        dishId: row.id,
        allergenCode: code,
        status: presentCodes.has(code) ? 'CONTAINS' : 'VERIFIED_ABSENT',
      }));
    });
    if (facts.length) {
      await prisma.orm.public.DishAllergenFact.createAll(facts, {
        onConflict: 'skip',
        conflictOn: ['dishId', 'allergenCode'],
      });
    }
  }

  console.log(`Seed complete: ${restaurants.length} restaurants, ${dishes.length} dishes.`);
}

main()
  .catch((error: unknown) => {
    console.error('Dataset import failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.close());
