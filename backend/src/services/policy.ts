type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
type VegType = 'veg' | 'egg' | 'nonveg';

export function normalizeAllergen(value: string): string {
  return value.toLocaleLowerCase().trim().replace(/[^a-z0-9]/g, '').replace(/s$/, '');
}

export function dishPolicyIssue(
  profile: { diet: Diet; allergens: readonly (string | null)[] | null },
  dish: {
    vegType: VegType;
    jainFriendly: boolean;
    allergens: readonly (string | null)[] | null;
    allergenFacts?: readonly { allergenCode: string; status: string }[];
  },
): string | undefined {
  const dietAllowed =
    profile.diet === 'nonveg' ||
    (profile.diet === 'veg' && dish.vegType === 'veg') ||
    (profile.diet === 'eggetarian' && dish.vegType !== 'nonveg') ||
    (profile.diet === 'jain' && dish.jainFriendly);
  if (!dietAllowed) return 'dish does not match the user diet';

  const userAllergens = new Set((profile.allergens ?? []).filter((item): item is string => typeof item === 'string').map(normalizeAllergen).filter(Boolean));
  const listedDishAllergens = (dish.allergens ?? []).filter((item): item is string => typeof item === 'string').map(normalizeAllergen);
  if ([...userAllergens].some((item) => listedDishAllergens.includes(item))) {
    return 'dish contains an allergen from the user profile';
  }
  for (const allergen of userAllergens) {
    const fact = dish.allergenFacts?.find((item) => normalizeAllergen(item.allergenCode) === allergen);
    if (!fact) return 'dish allergen facts are unavailable';
    const status = fact.status.trim().toLocaleUpperCase();
    if (status === 'CONTAINS' || status === 'MAY_CONTAIN' || status === 'TRACE') {
      return 'dish contains or may contain an allergen from the user profile';
    }
    if (status !== 'FREE_FROM' && status !== 'VERIFIED_ABSENT') {
      return 'dish allergen facts are unavailable';
    }
  }
  return undefined;
}

type RestaurantHour = { weekday: number; opensAt: string; closesAt: string };

function minuteOfDay(value: string): number | undefined {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return undefined;
  return hour * 60 + minute;
}

function indiaClock(now: Date): { weekday: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const weekday = new Map([['Sun', 0], ['Mon', 1], ['Tue', 2], ['Wed', 3], ['Thu', 4], ['Fri', 5], ['Sat', 6]]).get(values.weekday ?? '');
  const hour = Number(values.hour);
  const minute = Number(values.minute);
  return { weekday: weekday ?? -1, minute: hour * 60 + minute };
}

export function restaurantCanTakeOrders(
  restaurant: { isOpen: boolean; hours?: readonly RestaurantHour[] } | null | undefined,
  now = new Date(),
): boolean {
  if (!restaurant || !restaurant.isOpen || !restaurant.hours?.length) return false;
  const local = indiaClock(now);
  if (local.weekday < 0) return false;
  const previousWeekday = (local.weekday + 6) % 7;
  for (const hours of restaurant.hours) {
    const opensAt = minuteOfDay(hours.opensAt);
    const closesAt = minuteOfDay(hours.closesAt);
    if (opensAt === undefined || closesAt === undefined || hours.weekday < 0 || hours.weekday > 6 || opensAt === closesAt) continue;
    if (hours.weekday === local.weekday && opensAt < closesAt && local.minute >= opensAt && local.minute < closesAt) return true;
    if (hours.weekday === local.weekday && opensAt > closesAt && local.minute >= opensAt) return true;
    if (hours.weekday === previousWeekday && opensAt > closesAt && local.minute < closesAt) return true;
  }
  return false;
}
