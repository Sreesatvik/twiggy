import { avoid, edit, limits } from '../services/cart-edits.js';
import { z } from 'zod';

export const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const dishId = z.string().regex(/^D\d{4}$/);
export const restaurantId = z.string().regex(/^R\d{3}$/);
const text = z.string().min(1);
const amount = z.number().int().nonnegative();
const rating = z.number().min(0).max(5);
const spice = amount.max(5);
const diet = z.enum(['veg', 'egg', 'nonveg']);
const eta = z.object({
  distanceKm: z.number().nonnegative(),
  estimatedRoadDistanceKm: z.number().nonnegative(),
  travelMinutes: amount,
  prepMinutes: amount,
  totalMinutes: amount,
});
const restaurant = z.object({
  id: restaurantId,
  name: text,
  city: text,
  cuisine: text,
  rating,
  isOpen: z.boolean(),
});
const attributes = {
  price: amount,
  vegType: diet,
  jainFriendly: z.boolean(),
  spiceLevel: spice,
};
const dish = z.object({
  id: dishId,
  restaurantId,
  name: text,
  ...attributes,
  prepMinutes: amount,
  rating,
  allergens: z
    .array(text.nullable())
    .nullable()
    .describe('Listed allergens. Missing information is not proof of absence.'),
});
const line = z.object({
  dishId,
  dishName: text,
  restaurantId,
  quantity: amount.positive(),
  priceEach: amount,
  lineTotal: amount,
});
const status = z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']);
const order = z.object({
  id,
  status,
  total: amount,
  deliveryEtaMin: amount,
  restaurantId,
  items: z.array(line).min(1),
  events: z.array(
    z.object({
      from: status.nullable(),
      to: status,
      createdAt: z.string().datetime(),
    }),
  ),
});
export const cart = z.object({
  id,
  version: amount,
  subtotal: amount,
  constraints: limits.nullable().optional(),
  items: z.array(
    z.object({
      id,
      dishId,
      quantity: amount.positive(),
      priceEach: amount,
      dish: dish
        .extend({
          restaurant: restaurant.pick({ id: true, name: true, city: true, cuisine: true }).nullable(),
        })
        .nullable(),
    }),
  ),
});
export const preview = z.object({
  confirmationId: id,
  expiresAt: z.string().datetime(),
  total: amount,
  deliveryEtaMinutes: amount,
  address: z.object({
    id,
    version: amount,
    label: text,
    addressText: text,
    city: text,
    latitude: z.number(),
    longitude: z.number(),
  }),
  items: z.array(line).min(1),
  requiresAdditionalConfirmation: z.boolean(),
  additionalConfirmationReason: z.enum(['total_over_2000', 'profile_budget_exceeded']).nullable(),
  approvalUrl: z
    .string()
    .url()
    .nullable()
    .describe('Only the customer can approve in Twiggy. Null for ordinary orders.'),
});

// Parse before serializing either representation. This removes private ORM columns
// and untrusted free-text restaurant descriptions from both text and JSON.
export const outputs = {
  search_restaurants: z.object({
    restaurants: z.array(restaurant.extend({ eta, matchingDishCount: amount })),
  }),
  search_menu: z.object({
    dishes: z.array(
      z.object({
        dishId,
        dishName: text,
        restaurantId,
        restaurantName: text,
        city: text,
        cuisine: text,
        restaurantRating: rating,
        dishRating: rating,
        ...attributes,
        eta,
      }),
    ),
  }),
  get_menu: z.object({ restaurant, dishes: z.array(dish) }),
  add_to_cart: cart,
  view_cart: cart,
  preview_order: preview,
  place_order: order,
  track_order: order,
  cancel_order: order,
};

export const filters = {
  jain_only: z.boolean().optional(),
  vegetarian_only: z.boolean().optional(),
  max_spice_level: spice.optional(),
  avoid: avoid.optional().describe('Additional allergens to exclude. Profile rules always apply.'),
  city: z.string().trim().min(1).max(80).optional().describe('Defaults to the profile city.'),
  cuisine: z.string().trim().min(1).max(80).optional(),
  max_price: amount.optional().describe('Inclusive price per dish in INR, not cart total.'),
  min_rating: rating.optional().describe('Minimum restaurant rating out of five.'),
  max_eta_minutes: amount.positive().optional().describe('Maximum preparation plus travel time in minutes.'),
  min_spice_level: spice.optional().describe('Minimum spice level from 0 to 5.'),
};
export const inputs = {
  search_restaurants: z.object(filters).strict(),
  search_menu: z
    .object({
      ...filters,
      restaurant_id: restaurantId.optional(),
      query: z
        .string()
        .trim()
        .max(240)
        .optional()
        .describe('Dish, restaurant or cuisine words. Omit for broad searches.'),
    })
    .strict(),
  get_menu: z
    .object({
      restaurant_id: restaurantId.describe('Restaurant ID from search_restaurants.'),
    })
    .strict(),
  add_to_cart: z
    .object({
      expected_version: amount.optional().describe('Version from view_cart. Requires an idempotency key.'),
      additional_edits: z
        .array(edit)
        .max(7)
        .optional()
        .describe('Commit these changes with the primary edit. Requires expected_version.'),
      limits: limits.optional().describe('Extra cart restrictions. Requires expected_version.'),
      dish_id: dishId.describe('Dish ID from search_menu or get_menu.'),
      quantity: amount.min(1).max(20).optional().describe('Required for set. Defaults to one for add.'),
      operation: z
        .enum(['add', 'set', 'remove'])
        .optional()
        .describe('Defaults to add. Remove deletes the entire line.'),
      idempotency_key: z
        .string()
        .regex(/^[a-zA-Z0-9:_-]{1,160}$/)
        .optional()
        .describe('Reuse for retries of the same add only.'),
    })
    .strict(),
  view_cart: z.object({}).strict(),
  preview_order: z.object({}).strict(),
  place_order: z
    .object({
      confirmation_id: id.describe('Unexpired confirmationId from the current preview. Never invent it.'),
    })
    .strict(),
  track_order: z.object({ order_id: id.describe('Order id returned by place_order.') }).strict(),
  cancel_order: z
    .object({
      order_id: id.describe('Order id explicitly selected for cancellation.'),
    })
    .strict(),
};
