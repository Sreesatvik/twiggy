export type Dish = {
  dishId: string;
  dishName: string;
  restaurantName: string;
  price: number;
  eta: { totalMinutes: number };
  vegType: string;
  jainFriendly: boolean;
  spiceLevel: number;
};
export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type ChatMessage = { role: 'user' | 'assistant'; content: string };
export type Profile = {
  city: string;
  diet: Diet;
  budget: number;
  allergens: string[];
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  version?: number;
};
export type Address = {
  id: string;
  label: string;
  addressText: string;
  city: string;
  latitude: number;
  longitude: number;
  isDefault: boolean;
};
export type CartItem = {
  id: string;
  dishId: string;
  quantity: number;
  priceEach: number;
  dish: { name: string; restaurant: { name: string } | null };
};
export type Cart = { id?: string; version?: number; items: CartItem[]; subtotal: number };
export type TraceStatus = 'running' | 'success' | 'error' | 'awaiting_confirmation';
export type Trace = {
  callIndex?: number;
  name: string;
  status: TraceStatus;
  arguments: Record<string, unknown>;
  result?: unknown;
};
export type Preview = {
  address: Address;
  expiresAt: string;
  confirmationId: string;
  total: number;
  deliveryEtaMinutes: number;
  requiresAdditionalConfirmation: boolean;
  additionalConfirmationReason: string | null;
  items: Array<{ dishName: string; quantity: number; lineTotal: number }>;
};
export type Order = {
  id: string;
  status: string;
  total: number;
  deliveryEtaMin: number;
  items: { dishId: string; dishName: string; quantity: number; lineTotal: number }[];
  events: { to: string; createdAt: string }[];
};
export type ChatResult = {
  reply: string;
  trace: Trace[];
  pendingConfirmation?: Preview;
  placedOrder?: Order;
  conversationId?: string;
  turnId?: string;
  state?: string;
};
export type RetryTurn = { turnId: string; messages: ChatMessage[]; confirmationId?: string };

export type Session = {
  conversationId?: string;
  messages?: ChatMessage[];
  order?: Order;
  token: string;
  csrfToken: string;
  profile: Profile;
  addresses: Address[];
  cart: Cart;
};
