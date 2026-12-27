import { applyEdits, batch, checkLimits, lockCheckout } from './services/cart-edits.js';
import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { prisma } from './db/client.js';
import { cityCenter, deliveryEstimate } from './services/eta.js';
import { orderChanges, startOrderSimulator } from './services/order-simulator.js';
import { dishPolicyIssue, normalizeAllergen, restaurantCanTakeOrders } from './services/policy.js';
import { handleMcpRequest } from './mcp/server.js';
import { runGenieChat } from './agent/genie.js';

const app = express();
const TURN_LEASE_MS = 5 * 60 * 1000;
const scrypt = promisify(scryptCallback);
app.use(express.json({ limit: '1mb' }));

function beginEventStream(res: Response): void {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const heartbeat = setInterval(() => {
    if (!res.destroyed && !res.writableEnded) res.write(': keepalive\n\n');
  }, 15000);
  res.on('close', () => clearInterval(heartbeat));
}

function sendEvent(res: Response, event: string, data: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

type DbTransaction = Parameters<Parameters<typeof prisma.transaction>[0]>[0];

type AuthRequest = Request & { userId: string };
type BrowserAuthRequest = Request & { userId: string; browserSessionId: string; csrfTokenHash: string };
type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
const dietValues = new Set<string>(['veg', 'jain', 'eggetarian', 'nonveg']);

async function cartForUser(userId: string) {
  return prisma.orm.public.Cart.where({ userId })
    .include('items', (items) => items.include('dish', (dish) => dish.include('allergenFacts').include('restaurant', (restaurant) => restaurant.include('hours'))))
    .first();
}

function hasDish<T extends { dish: { restaurant: unknown } | null }>(
  item: T,
): item is T & {
  dish: NonNullable<T['dish']> & {
    restaurant: NonNullable<NonNullable<T['dish']>['restaurant']>;
  };
} {
  return item.dish !== null && item.dish !== undefined && item.dish.restaurant !== null && item.dish.restaurant !== undefined;
}

function objectBody(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length ? value.trim() : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function cleanAllergenLabels(values: unknown): string[] | undefined {
  if (!Array.isArray(values)) return undefined;
  const labelsByCode = new Map<string, string>();
  for (const label of values) {
    if (typeof label !== 'string' || /[,;\r\n]/.test(label)) return undefined;
    const cleaned = label.trim();
    const code = normalizeAllergen(cleaned);
    if (!code) return undefined;
    if (code && !labelsByCode.has(code)) labelsByCode.set(code, cleaned);
  }
  return [...labelsByCode.values()];
}

function routeParam(req: Request, name: string): string | undefined {
  const value = req.params[name];
  return typeof value === 'string' ? value : undefined;
}

function tokenDigest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

async function issueToken(userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await prisma.orm.public.AuthToken.create({
    userId,
    tokenHash: tokenDigest(token),
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  });
  return token;
}

async function authenticate(req: Request, res: Response, next: NextFunction) {
  try {
    const match = /^Bearer\s+(.+)$/i.exec(req.header('authorization') ?? '');
    if (!match) return res.status(401).json({ error: 'missing_bearer_token' });
    const authToken = await prisma.orm.public.AuthToken.where({ tokenHash: tokenDigest(match[1]) }).first();
    if (!authToken || authToken.revokedAt || authToken.expiresAt <= new Date()) {
      return res.status(401).json({ error: 'invalid_or_expired_token' });
    }
    (req as AuthRequest).userId = authToken.userId;
    next();
  } catch (error) {
    next(error);
  }
}

function cookieValue(req: Request, name: string): string | undefined {
  const cookieHeader = req.header('cookie');
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); }
    catch { return undefined; }
  }
  return undefined;
}

async function issueBrowserSession(userId: string, res: Response): Promise<string> {
  const sessionToken = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);
  await prisma.orm.public.Session.create({
    userId,
    tokenHash: tokenDigest(sessionToken),
    csrfTokenHash: tokenDigest(csrfToken),
    expiresAt,
  });
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `twiggy_session=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200${secure}`);
  return csrfToken;
}

async function authenticateBrowserSession(req: Request, res: Response, next: NextFunction) {
  try {
    const sessionToken = cookieValue(req, 'twiggy_session');
    if (!sessionToken) return res.status(401).json({ error: 'browser_session_required' });
    const session = await prisma.orm.public.Session.where({ tokenHash: tokenDigest(sessionToken) }).first();
    if (!session || session.revokedAt || session.expiresAt <= new Date()) {
      return res.status(401).json({ error: 'browser_session_invalid_or_expired' });
    }
    (req as BrowserAuthRequest).userId = session.userId;
    (req as BrowserAuthRequest).browserSessionId = session.id;
    (req as BrowserAuthRequest).csrfTokenHash = session.csrfTokenHash;
    next();
  } catch (error) {
    next(error);
  }
}

function validCsrfToken(req: Request, expectedHash: string): boolean {
  const supplied = req.header('x-csrf-token');
  if (!supplied) return false;
  const actual = Buffer.from(tokenDigest(supplied));
  const expected = Buffer.from(expectedHash);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function validBudget(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;
}

function validProfilePoint(body: Record<string, unknown>) {
  if (body.latitude === undefined && body.longitude === undefined) return true;
  const lat = numberValue(body.latitude);
  const lon = numberValue(body.longitude);
  return lat !== undefined && lon !== undefined && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function profileInput(body: Record<string, unknown>) {
  const diet = stringValue(body.diet);
  const city = stringValue(body.city);
  const budget = body.budget === undefined ? 500 : body.budget;
  const allergens = body.allergens === undefined ? [] : cleanAllergenLabels(body.allergens);
  if (!diet || !dietValues.has(diet) || !city || !validBudget(budget) || !allergens || !validProfilePoint(body)) return undefined;
  const latitude = numberValue(body.latitude);
  const longitude = numberValue(body.longitude);
  if ((latitude === undefined) !== (longitude === undefined)) return undefined;
  return {
    city,
    diet: diet as Diet,
    budget,
    allergens,
    address: stringValue(body.address),
    latitude,
    longitude,
  };
}

async function createUserWithProfile(body: Record<string, unknown>, email?: string, passwordHash?: string, evaluationAddress = false) {
  const profile = profileInput(body);
  if (!profile) throw Object.assign(new Error('invalid_profile'), { status: 400 });
  return prisma.transaction(async (tx) => {
    const user = await tx.orm.public.User.create({
      ...(email ? { email } : {}),
      ...(passwordHash ? { passwordHash } : {}),
    });
    const createdProfile = await tx.orm.public.Profile.create({ userId: user.id, ...profile });
    await syncProfileAllergens(tx, user.id, profile.allergens);
    await tx.orm.public.Cart.create({ userId: user.id });
    if (evaluationAddress) {
      const center = cityCenter(profile.city);
      await tx.orm.public.Address.create({
        userId: user.id,
        label: 'Evaluation location',
        addressText: `Synthetic evaluation location, ${profile.city}`,
        city: profile.city,
        latitude: profile.latitude ?? center.latitude,
        longitude: profile.longitude ?? center.longitude,
        isDefault: true,
      });
    }
    return { ...user, profile: createdProfile };
  });
}

async function syncProfileAllergens(tx: DbTransaction, userId: string, allergens: readonly string[]) {
  const labelsByCode = new Map<string, string>();
  for (const label of allergens) {
    const code = normalizeAllergen(label);
    if (code) labelsByCode.set(code, label.trim());
  }
  for (const [code, label] of labelsByCode) {
    await tx.orm.public.AllergenCatalogue.upsert({
      create: { code, label },
      update: {},
      conflictOn: ['code'],
    });
  }
  await tx.orm.public.ProfileAllergen.where({ userId }).deleteAll();
  const rows = [...labelsByCode.keys()].map((allergenCode) => ({ userId, allergenCode }));
  if (rows.length) {
    await tx.orm.public.ProfileAllergen.createAll(rows, {
      onConflict: 'skip',
      conflictOn: ['userId', 'allergenCode'],
    });
  }
}

function safeUser(user: { id: string; email: string | null; profile: unknown }) {
  return { id: user.id, email: user.email, profile: user.profile };
}

async function passwordHash(password: string, salt = randomBytes(16).toString('hex')) {
  const key = (await scrypt(password, salt, 64)) as Buffer;
  return `${salt}:${key.toString('hex')}`;
}

async function passwordMatches(password: string, saved: string) {
  const [salt, expectedHex] = saved.split(':');
  if (!salt || !expectedHex) return false;
  const actual = (await scrypt(password, salt, 64)) as Buffer;
  const expected = Buffer.from(expectedHex, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

app.post('/api/eval/token', async (req, res, next) => {
  try {
    const user = await createUserWithProfile(objectBody(req.body), undefined, undefined, true);
    res.status(201).json({ token: await issueToken(user.id) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/signup', async (req, res, next) => {
  try {
    const body = objectBody(req.body);
    const email = stringValue(body.email)?.toLowerCase();
    const password = stringValue(body.password);
    if (!email || !password || password.length < 10) return res.status(400).json({ error: 'email_and_password_of_10_chars_required' });
    const user = await createUserWithProfile(body, email, await passwordHash(password));
    const token = await issueToken(user.id);
    const csrfToken = await issueBrowserSession(user.id, res);
    res.status(201).json({ token, csrfToken, user: safeUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const body = objectBody(req.body);
    const email = stringValue(body.email)?.toLowerCase();
    const password = stringValue(body.password);
    if (!email || !password) return res.status(400).json({ error: 'email_and_password_required' });
    const user = await prisma.orm.public.User.where({ email }).include('profile').first();
    if (!user?.passwordHash || !(await passwordMatches(password, user.passwordHash))) {
      return res.status(401).json({ error: 'invalid_credentials' });
    }
    const token = await issueToken(user.id);
    const csrfToken = await issueBrowserSession(user.id, res);
    res.json({ token, csrfToken, user: safeUser(user) });
  } catch (error) {
    next(error);
  }
});

// A tab keeps only its CSRF proof and opaque workspace IDs. The HttpOnly
// cookie is required to recover a browser credential, never an MCP test token.
function resumeToken(req: Request) {
  return tokenDigest('twiggy-browser:' + cookieValue(req, 'twiggy_session'));
}

app.post('/api/auth/restore', authenticateBrowserSession, async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const { userId, browserSessionId, csrfTokenHash } = req as BrowserAuthRequest;
    if (!validCsrfToken(req, csrfTokenHash)) return res.status(403).json({ error: 'csrf_token_invalid' });
    const session = await prisma.orm.public.Session.where({ id: browserSessionId, userId, revokedAt: null }).first();
    if (!session || session.expiresAt <= new Date()) return res.sendStatus(401);
    const token = resumeToken(req);
    const auth = await prisma.orm.public.AuthToken.upsert({
      create: { userId, tokenHash: tokenDigest(token), expiresAt: session.expiresAt },
      update: {}, conflictOn: ['tokenHash'],
    });
    if (auth.revokedAt || auth.userId !== userId) return res.sendStatus(401);
    const conversationId = stringValue(objectBody(req.body).conversationId);
    const messages = conversationId ? await prisma.orm.public.Message.where({ userId, conversationId })
      .orderBy(m => m.sequenceNo.desc()).limit(60).all() : [];
    const order = await prisma.orm.public.Order.where({ userId }).orderBy(o => o.createdAt.desc())
      .include('items').include('events', e => e.orderBy(row => row.createdAt.asc())).first();
    res.json({ token, conversationId: messages.length ? conversationId : undefined, order,
      messages: messages.reverse().map(({role, content}) => ({role, content})) });
  } catch (error) { next(error); }
});

app.post('/api/auth/logout', authenticateBrowserSession, async (req, res, next) => {
  try {
    const browserReq = req as BrowserAuthRequest;
    if (!validCsrfToken(req, browserReq.csrfTokenHash)) return res.status(403).json({ error: 'csrf_token_invalid' });
    await prisma.orm.public.Session.where({ id: browserReq.browserSessionId, userId: browserReq.userId })
      .updateFirst({ revokedAt: new Date() });
    await prisma.orm.public.AuthToken.where({ userId: browserReq.userId, tokenHash: tokenDigest(resumeToken(req)) })
      .updateAndCount({ revokedAt: new Date() });
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `twiggy_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
    res.json({ loggedOut: true });
  } catch (error) {
    next(error);
  }
});

app.get('/api/profile', authenticate, async (req, res, next) => {
  try {
    const user = await prisma.orm.public.User.where({ id: (req as AuthRequest).userId }).include('profile').first();
    if (!user) return res.status(404).json({ error: 'user_not_found' });
    res.json(safeUser(user));
  } catch (error) {
    next(error);
  }
});

app.patch('/api/profile', authenticate, async (req, res, next) => {
  try {
    const userId = (req as AuthRequest).userId;
    const body = objectBody(req.body);
    const current = await prisma.orm.public.Profile.where({ userId }).first();
    if (!current) return res.status(404).json({ error: 'profile_not_found' });
    const diet = body.diet === undefined ? current.diet : stringValue(body.diet);
    const city = body.city === undefined ? current.city : stringValue(body.city);
    const budget = body.budget === undefined ? current.budget : numberValue(body.budget);
    const allergens = cleanAllergenLabels(body.allergens === undefined ? current.allergens : body.allergens);
    if (!diet || !dietValues.has(diet) || !city || !validBudget(budget) || !allergens || !validProfilePoint(body)) {
      return res.status(400).json({ error: 'invalid_profile_update' });
    }
    const latitude = body.latitude === undefined ? current.latitude : numberValue(body.latitude);
    const longitude = body.longitude === undefined ? current.longitude : numberValue(body.longitude);
    if ((latitude === null) !== (longitude === null) || (latitude === undefined) !== (longitude === undefined)) {
      return res.status(400).json({ error: 'latitude_and_longitude_must_be_set_together' });
    }
    const profile = await prisma.transaction(async (tx) => {
      const updated = await tx.orm.public.Profile.where({ userId, version: current.version }).updateFirst({
        diet: diet as Diet,
        city,
        budget: budget as number,
        allergens: allergens as string[],
        address: body.address === undefined ? current.address : stringValue(body.address) ?? null,
        latitude: latitude as number | null,
        longitude: longitude as number | null,
        version: current.version + 1,
      });
      if (!updated) throw Object.assign(new Error('profile_changed_reload'), { status: 409 });
      await syncProfileAllergens(tx, userId, allergens);
      return updated;
    });
    res.json(profile);
  } catch (error) {
    next(error);
  }
});

app.get('/api/addresses', authenticate, async (req, res, next) => {
  try {
    const addresses = await prisma.orm.public.Address
      .where({ userId: (req as AuthRequest).userId, archivedAt: null })
      .orderBy((address) => address.createdAt.asc())
      .all();
    res.json({ addresses });
  } catch (error) {
    next(error);
  }
});

app.post('/api/addresses', authenticate, async (req, res, next) => {
  try {
    const userId = (req as AuthRequest).userId;
    const body = objectBody(req.body);
    const addressText = stringValue(body.addressText);
    const city = stringValue(body.city);
    const latitude = numberValue(body.latitude);
    const longitude = numberValue(body.longitude);
    const label = stringValue(body.label) ?? 'Home';
    if (!addressText || !city || latitude === undefined || longitude === undefined ||
      latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180 ||
      (body.isDefault !== undefined && typeof body.isDefault !== 'boolean')) {
      return res.status(400).json({ error: 'valid_address_text_city_coordinates_required' });
    }

    const address = await prisma.transaction(async (tx) => {
      await lockCheckout(tx, userId);
      const existing = await tx.orm.public.Address.where({ userId, archivedAt: null }).all();
      const makeDefault = body.isDefault === true || existing.length === 0;
      if (makeDefault) {
        await tx.orm.public.Address.where({ userId, archivedAt: null, isDefault: true }).updateAll({ isDefault: false });
      }
      return tx.orm.public.Address.create({
        userId,
        label,
        addressText,
        city,
        latitude,
        longitude,
        isDefault: makeDefault,
      });
    });
    res.status(201).json(address);
  } catch (error) {
    next(error);
  }
});

app.patch('/api/addresses/:addressId', authenticate, async (req, res, next) => {
  try {
    const userId = (req as AuthRequest).userId;
    const addressId = routeParam(req, 'addressId');
    if (!addressId) return res.status(400).json({ error: 'address_id_required' });
    const body = objectBody(req.body);
    const changes: {
      label?: string;
      addressText?: string;
      city?: string;
      latitude?: number;
      longitude?: number;
      isDefault?: boolean;
    } = {};
    if (body.label !== undefined) {
      const label = stringValue(body.label);
      if (!label) return res.status(400).json({ error: 'label_must_be_nonempty' });
      changes.label = label;
    }
    if (body.addressText !== undefined) {
      const addressText = stringValue(body.addressText);
      if (!addressText) return res.status(400).json({ error: 'address_text_must_be_nonempty' });
      changes.addressText = addressText;
    }
    if (body.city !== undefined) {
      const city = stringValue(body.city);
      if (!city) return res.status(400).json({ error: 'city_must_be_nonempty' });
      changes.city = city;
    }
    if (body.latitude !== undefined) {
      const latitude = numberValue(body.latitude);
      if (latitude === undefined || latitude < -90 || latitude > 90) return res.status(400).json({ error: 'latitude_invalid' });
      changes.latitude = latitude;
    }
    if (body.longitude !== undefined) {
      const longitude = numberValue(body.longitude);
      if (longitude === undefined || longitude < -180 || longitude > 180) return res.status(400).json({ error: 'longitude_invalid' });
      changes.longitude = longitude;
    }
    if (body.isDefault !== undefined && typeof body.isDefault !== 'boolean') return res.status(400).json({ error: 'isDefault_must_be_boolean' });
    if (!Object.keys(changes).length && body.isDefault === undefined) return res.status(400).json({ error: 'address_update_required' });

    const updated = await prisma.transaction(async (tx) => {
      await lockCheckout(tx, userId);
      const current = await tx.orm.public.Address.where({ id: addressId, userId, archivedAt: null }).first();
      if (!current) return undefined;
      if (body.isDefault === false && current.isDefault) {
        throw Object.assign(new Error('set_another_default_address_first'), { status: 409 });
      }
      if (body.isDefault === true) {
        await tx.orm.public.Address.where({ userId, archivedAt: null, isDefault: true })
          .where((address) => address.id.neq(addressId))
          .updateAll({ isDefault: false });
        changes.isDefault = true;
      }
      return tx.orm.public.Address.where({ id: addressId, userId, archivedAt: null })
        .updateFirst({ ...changes, version: current.version + 1 });
    });
    if (!updated) return res.status(404).json({ error: 'address_not_found' });
    res.json(updated);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/addresses/:addressId', authenticate, async (req, res, next) => {
  try {
    const userId = (req as AuthRequest).userId;
    const addressId = routeParam(req, 'addressId');
    if (!addressId) return res.status(400).json({ error: 'address_id_required' });
    const archived = await prisma.transaction(async (tx) => {
      await lockCheckout(tx, userId);
      const current = await tx.orm.public.Address.where({ id: addressId, userId, archivedAt: null }).first();
      if (!current) return false;
      if (current.isDefault) {
        const replacement = await tx.orm.public.Address.where({ userId, archivedAt: null })
          .where((address) => address.id.neq(addressId))
          .orderBy((address) => address.createdAt.asc())
          .first();
        if (replacement) {
          await tx.orm.public.Address.where({ id: replacement.id, userId })
            .updateFirst({ isDefault: true, version: replacement.version + 1 });
        }
      }
      await tx.orm.public.Address.where({ id: addressId, userId, archivedAt: null })
        .updateFirst({ archivedAt: new Date(), isDefault: false, version: current.version + 1 });
      return true;
    });
    if (!archived) return res.status(404).json({ error: 'address_not_found' });
    res.json({ addressId, archived: true });
  } catch (error) {
    next(error);
  }
});

app.get('/api/restaurants', authenticate, async (req, res, next) => {
  try {
    const user = await prisma.orm.public.User.where({ id: (req as AuthRequest).userId }).include('profile').first();
    if (!user?.profile) return res.status(404).json({ error: 'profile_not_found' });
    const destination = await prisma.orm.public.Address.where({ userId: user.id, archivedAt: null, isDefault: true }).first();
    const city = stringValue(req.query.city) ?? user.profile.city;
    const cuisine = stringValue(req.query.cuisine);
    const minRating = Number(req.query.minRating ?? 0);
    const maxPrice = Number(req.query.maxPrice ?? Number.MAX_SAFE_INTEGER);
    const maxEta = Number(req.query.maxEta ?? Number.MAX_SAFE_INTEGER);
    const minSpice = Number(req.query.minSpice ?? 0);
    const maxSpice = Number(req.query.maxSpice ?? Number.MAX_SAFE_INTEGER);
    const vegetarianOnly = req.query.vegetarianOnly === 'true';
    const jainOnly = req.query.jainOnly === 'true';
    const avoid = [req.query.avoid ?? []].flat().filter((a): a is string => typeof a === 'string');
    const restaurantRows = await prisma.orm.public.Restaurant.where({ isOpen: true }).include('dishes', (dishes) => dishes.include('allergenFacts')).include('hours').all();
    const matches = restaurantRows.flatMap((restaurant) => {
      if (!restaurantCanTakeOrders(restaurant)) return [];
      if (restaurant.city.toLocaleLowerCase() !== city.toLocaleLowerCase()) return [];
      if (cuisine && !restaurant.cuisine.toLocaleLowerCase().includes(cuisine.toLocaleLowerCase())) return [];
      if (restaurant.rating < (Number.isFinite(minRating) ? minRating : 0)) return [];
      const eligible = restaurant.dishes.filter((dish) =>
        dish.price <= (Number.isFinite(maxPrice) ? maxPrice : Number.MAX_SAFE_INTEGER) &&
        dish.spiceLevel >= minSpice && dish.spiceLevel <= maxSpice &&
        (!vegetarianOnly || dish.vegType === 'veg') &&
        (!jainOnly || (dish.jainFriendly && dish.vegType === 'veg')) &&
        !dishPolicyIssue({ diet: 'nonveg', allergens: avoid }, dish) &&
        !dishPolicyIssue(user.profile!, dish),
      );
      if (!eligible.length) return [];
      const onTime = eligible
        .map((dish) => ({ dish, eta: deliveryEstimate(restaurant, user.profile!, dish.prepMinutes, destination ?? undefined) }))
        .filter((item) => item.eta.totalMinutes <= maxEta)
        .sort((a, b) => a.dish.price - b.dish.price || a.eta.totalMinutes - b.eta.totalMinutes);
      const best = onTime[0];
      return best ? [{ id: restaurant.id, name: restaurant.name, city: restaurant.city, cuisine: restaurant.cuisine, rating: restaurant.rating, isOpen: restaurant.isOpen, eta: best.eta, matchingDishCount: onTime.length }] : [];
    });
    res.json({ restaurants: matches });
  } catch (error) {
    next(error);
  }
});

app.get('/api/restaurants/:restaurantId/menu', authenticate, async (req, res, next) => {
  try {
    const restaurantId = routeParam(req, 'restaurantId');
    if (!restaurantId) return res.status(400).json({ error: 'restaurant_id_required' });
    const restaurant = await prisma.orm.public.Restaurant.where({ id: restaurantId }).include('dishes', (dishes) => dishes.include('allergenFacts')).include('hours').first();
    if (!restaurant) return res.status(404).json({ error: 'restaurant_not_found' });
    res.json({
      restaurant: { id: restaurant.id, name: restaurant.name, city: restaurant.city, cuisine: restaurant.cuisine, description: restaurant.description, rating: restaurant.rating, isOpen: restaurantCanTakeOrders(restaurant) },
      dishes: restaurant.dishes,
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/menu/search', authenticate, async (req, res, next) => {
  try {
    const user = await prisma.orm.public.User.where({ id: (req as AuthRequest).userId }).include('profile').first();
    if (!user?.profile) return res.status(404).json({ error: 'profile_not_found' });
    const destination = await prisma.orm.public.Address.where({ userId: user.id, archivedAt: null, isDefault: true }).first();
    const query = stringValue(req.query.query)?.toLocaleLowerCase();
    const avoid=[req.query.avoid??[]].flat().filter((a):a is string=>typeof a==='string');
    const restaurantId=stringValue(req.query.restaurantId);
    const queryTerms = query?.replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean) ?? [];
    const city = stringValue(req.query.city) ?? user.profile.city;
    const cuisine = stringValue(req.query.cuisine)?.toLocaleLowerCase();
    const maxPrice = Number(req.query.maxPrice ?? Number.MAX_SAFE_INTEGER);
    const minRating = Number(req.query.minRating ?? 0);
    const maxEta = Number(req.query.maxEta ?? Number.MAX_SAFE_INTEGER);
    const minSpice = Number(req.query.minSpice ?? 0);
    const maxSpice = Number(req.query.maxSpice ?? Number.MAX_SAFE_INTEGER);
    const vegetarianOnly = req.query.vegetarianOnly === 'true';
    const jainOnly = req.query.jainOnly === 'true';
    const restaurants = await prisma.orm.public.Restaurant.where({ isOpen: true }).include('dishes', (dishes) => dishes.include('allergenFacts')).include('hours').all();
    const dishes = restaurants.flatMap((restaurant) => {
      if(restaurantId&&restaurant.id!==restaurantId)return [];
      if (!restaurantCanTakeOrders(restaurant)) return [];
      if (restaurant.city.toLocaleLowerCase() !== city.toLocaleLowerCase()) return [];
      if (cuisine && !restaurant.cuisine.toLocaleLowerCase().includes(cuisine)) return [];
      if (restaurant.rating < (Number.isFinite(minRating) ? minRating : 0)) return [];
      return restaurant.dishes.flatMap((dish) => {
        if (dish.price > (Number.isFinite(maxPrice) ? maxPrice : Number.MAX_SAFE_INTEGER)) return [];
        if (dish.spiceLevel < minSpice || dish.spiceLevel > maxSpice || (vegetarianOnly && dish.vegType !== 'veg') || (jainOnly && (!dish.jainFriendly || dish.vegType !== 'veg'))) return [];
        const searchableText = `${dish.name} ${restaurant.name} ${restaurant.cuisine}`.toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ');
        if (queryTerms.some((term) => !searchableText.includes(term))) return [];
        if (dishPolicyIssue(user.profile!, dish)||dishPolicyIssue({diet:'nonveg',allergens:avoid},dish)) return [];
        const eta = deliveryEstimate(restaurant, user.profile!, dish.prepMinutes, destination ?? undefined);
        if (eta.totalMinutes > maxEta) return [];
        return [{
          dishId: dish.id,
          dishName: dish.name,
          restaurantId: restaurant.id,
          restaurantName: restaurant.name,
          city: restaurant.city,
          cuisine: restaurant.cuisine,
          restaurantRating: restaurant.rating,
          dishRating: dish.rating,
          price: dish.price,
          vegType: dish.vegType,
          jainFriendly: dish.jainFriendly,
          spiceLevel: dish.spiceLevel,
          eta,
        }];
      });
    });
    dishes.sort((a, b) => a.price - b.price || a.eta.totalMinutes - b.eta.totalMinutes || b.dishRating - a.dishRating);
    res.json({ dishes: dishes.slice(0, 100) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/cart/edits',authenticate,async(req,res,next)=>{
  try{
    const userId=(req as AuthRequest).userId;
    const key=req.header('idempotency-key');
    const parsed=batch.safeParse(req.body);
    if(!parsed.success||!key||!/^[a-z0-9:_-]{1,160}$/i.test(key))return res.status(400).json({error:'invalid_cart_edit'});
    await applyEdits(userId,parsed.data,key);
    res.json(await cartForUser(userId));
  }catch(error){next(error)}
});

app.get('/api/cart', authenticate, async (req, res, next) => {
  try {
    const userId = (req as AuthRequest).userId;
    await prisma.orm.public.Cart.upsert({ create: { userId }, update: {}, conflictOn: ['userId'] });
    const cart = await cartForUser(userId);
    if (!cart) return res.status(404).json({ error: 'cart_not_found' });
    const subtotal = cart.items.reduce((sum, item) => sum + item.priceEach * item.quantity, 0);
    res.json({ id: cart.id, version: cart.version, items: cart.items, constraints:cart.constraints, subtotal });
  } catch (error) {
    next(error);
  }
});

app.post('/api/cart/items', authenticate, async (req, res, next) => {
  try {
    const userId = (req as AuthRequest).userId;
    const body = objectBody(req.body);
    const dishId = stringValue(body.dishId);
    const quantity = body.quantity === undefined ? 1 : numberValue(body.quantity);
    const idempotencyKey = req.header('idempotency-key');
    if (!dishId || quantity === undefined || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) return res.status(400).json({ error: 'dishId_and_quantity_1_to_20_required' });
    if (idempotencyKey && !/^[a-z0-9:_-]{1,160}$/i.test(idempotencyKey)) return res.status(400).json({ error: 'invalid_idempotency_key' });
    const replayed = await applyEdits(userId, {
      edits: [{ dish_id: dishId, quantity, operation: 'add' }], limits: {},
    }, idempotencyKey);
    res.status(replayed ? 200 : 201).json(await cartForUser(userId));
  } catch (error) {
    next(error);
  }
});

app.patch('/api/cart/items/:dishId', authenticate, async (req, res, next) => {
  try {
    const userId = (req as AuthRequest).userId;
    const dishId = routeParam(req, 'dishId');
    if (!dishId) return res.status(400).json({ error: 'dish_id_required' });
    const quantity = numberValue(objectBody(req.body).quantity);
    if (!Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > 20) return res.status(400).json({ error: 'quantity_1_to_20_required' });
    await applyEdits(userId, {
      edits: [{ dish_id: dishId, quantity: quantity as number, operation: 'set' }], limits: {},
    });
    res.json(await cartForUser(userId));
  } catch (error) {
    next(error);
  }
});

app.delete('/api/cart/items/:dishId', authenticate, async (req, res, next) => {
  try {
    const dishId = routeParam(req, 'dishId');
    if (!dishId) return res.status(400).json({ error: 'dish_id_required' });
    const userId = (req as AuthRequest).userId;
    // Removing an unavailable or newly unsafe dish must always remain possible.
    await prisma.transaction(async (tx) => {
      await lockCheckout(tx, userId);
      const db = tx.orm.public;
      const cart = await db.Cart.where({ userId }).first();
      if (!cart) throw Object.assign(new Error('cart_not_found'), { status: 404 });
      const removed = await db.CartItem.where({ cartId: cart.id, dishId }).deleteAndCount();
      if (!removed) return;
      const remaining = await db.CartItem.where({ cartId: cart.id }).first();
      await db.Cart.where({ id: cart.id }).updateFirst({
        ...(remaining ? {} : { restaurantId: null, constraints: {} }),
        version: cart.version + 1,
      });
    });
    res.json(await cartForUser(userId));
  } catch (error) {
    next(error);
  }
});

function cartFingerprint(cart: { items: Array<{
  dishId: string;
  quantity: number;
  priceEach: number;
  dish?: {
    name: string;
    restaurantId: string;
    vegType: string;
    jainFriendly: boolean;
    spiceLevel: number;
    allergens: readonly (string | null)[] | null;
    allergenFacts?: readonly { allergenCode: string; status: string }[];
  } | null;
}> }): string {
  const contents = [...cart.items].sort((a, b) => a.dishId.localeCompare(b.dishId)).map((item) => ({
    dishId: item.dishId,
    quantity: item.quantity,
    priceEach: item.priceEach,
    dish: item.dish ? {
      name: item.dish.name,
      restaurantId: item.dish.restaurantId,
      vegType: item.dish.vegType,
      jainFriendly: item.dish.jainFriendly,
      spiceLevel: item.dish.spiceLevel,
      allergens: item.dish.allergens,
      allergenFacts: item.dish.allergenFacts,
    } : null,
  }));
  return createHash('sha256').update(JSON.stringify(contents)).digest('hex');
}

app.post('/api/orders/preview', authenticate, async (req, res, next) => {
  try {
    const userId = (req as AuthRequest).userId;
    const [profile, cart, address] = await Promise.all([
      prisma.orm.public.Profile.where({ userId }).first(),
      cartForUser(userId),
      prisma.orm.public.Address.where({ userId, archivedAt: null, isDefault: true }).first(),
    ]);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    if (!cart?.items.length) return res.status(400).json({ error: 'cart_empty' });
    if (!address) return res.status(409).json({ error: 'default_address_required' });
    const cartItems = cart.items.filter(hasDish);
    if (cartItems.length !== cart.items.length) return res.status(409).json({ error: 'cart_has_unavailable_dish' });
    if (address.city !== profile.city || cartItems.some(item => item.dish.restaurant.city !== address.city)) return res.status(409).json({ error: 'delivery_city_mismatch' });
    const restaurantId = cartItems[0].dish.restaurantId;
    if (cartItems.some((item) => item.dish.restaurantId !== restaurantId)) return res.status(409).json({ error: 'cart_can_contain_one_restaurant_only' });
    if (cartItems.some((item) => item.priceEach !== item.dish.price)) return res.status(409).json({ error: 'cart_prices_changed_remove_and_readd_items' });
    for (const item of cartItems) {
      if (!restaurantCanTakeOrders(item.dish.restaurant)) return res.status(409).json({ error: 'restaurant_closed', restaurantId: item.dish.restaurantId });
      const issue = dishPolicyIssue(profile, item.dish);
      if (issue) return res.status(403).json({ error: 'dish_not_allowed', dishId: item.dishId, reason: issue });
    }
    const total = cartItems.reduce((sum, item) => sum + item.priceEach * item.quantity, 0);
    const eta = Math.max(...cartItems.map((item) => deliveryEstimate(item.dish.restaurant, profile, item.dish.prepMinutes, address).totalMinutes));
    checkLimits(cart.constraints,cartItems,total,eta);
    const effectiveConstraints = {
      diet: profile.diet,
      allergens: (profile.allergens ?? []).filter((item): item is string => typeof item === 'string'),
      budget: profile.budget,
      cart: cart.constraints,
    };
    const addressSnapshot = {
      id: address.id,
      version: address.version,
      label: address.label,
      addressText: address.addressText,
      city: address.city,
      latitude: address.latitude,
      longitude: address.longitude,
    };
    const snapshot = {
      cartVersion: cart.version,
      cartHash: cartFingerprint(cart),
      profileVersion: profile.version,
      effectiveConstraints,
      address: addressSnapshot,
      restaurantId,
      total,
      deliveryEtaMinutes: eta,
      items: cartItems.map((item) => ({
        dishId: item.dishId,
        dishName: item.dish.name,
        restaurantId: item.dish.restaurantId,
        quantity: item.quantity,
        priceEach: item.priceEach,
        lineTotal: item.priceEach * item.quantity,
        vegType: item.dish.vegType,
        allergens: item.dish.allergens ?? [],
      })),
    };
    const confirmation = await prisma.orm.public.OrderConfirmation.create({
      userId,
      cartVersion: cart.version,
      cartHash: cartFingerprint(cart),
      total,
      addressId: address.id,
      addressVersion: address.version,
      profileVersion: profile.version,
      effectiveConstraints,
      snapshot,
      status: 'PENDING',
      requiresAdditionalConfirmation: total > 2000 || total > profile.budget,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });
    res.json({
      confirmationId: confirmation.id,
      expiresAt: confirmation.expiresAt,
      total,
      deliveryEtaMinutes: eta,
      address: addressSnapshot,
      items: cartItems.map((item) => ({ dishId: item.dishId, dishName: item.dish.name, restaurantId: item.dish.restaurantId, quantity: item.quantity, priceEach: item.priceEach, lineTotal: item.priceEach * item.quantity })),
      requiresAdditionalConfirmation: confirmation.requiresAdditionalConfirmation,
      additionalConfirmationReason: total > 2000 ? 'total_over_2000' : total > profile.budget ? 'profile_budget_exceeded' : null,
    });
  } catch (error) {
    next(error);
  }
});

app.use(['/approve','/api/approvals'], (_req, res, next) => {
  res.set('Cache-Control','no-store');
  res.set('Content-Security-Policy',"frame-ancestors 'none'");
  res.set('Referrer-Policy','no-referrer');
  next();
});

app.get('/api/approvals/:confirmationId', authenticateBrowserSession, async (req, res, next) => {
  try {
    const confirmationId = routeParam(req, 'confirmationId');
    if (!confirmationId) return res.status(400).json({ error: 'confirmation_id_required' });
    const confirmation = await prisma.orm.public.OrderConfirmation
      .where({ id: confirmationId, userId: (req as BrowserAuthRequest).userId, status: 'PENDING', usedAt: null })
      .where((row) => row.expiresAt.gt(new Date()))
      .first();
    if (!confirmation) return res.status(404).json({ error: 'confirmation_not_found_expired_or_used' });
    res.json({
      confirmationId: confirmation.id,
      total: confirmation.total,
      snapshot: confirmation.snapshot,
      requiresAdditionalConfirmation: confirmation.requiresAdditionalConfirmation,
      requiresHighValueAcknowledgement: confirmation.total > 2000,
      expiresAt: confirmation.expiresAt,
      csrfTokenRequired: true,
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/approvals/:confirmationId', authenticateBrowserSession, async (req, res, next) => {
  try {
    const browserReq = req as BrowserAuthRequest;
    if (!validCsrfToken(req, browserReq.csrfTokenHash)) return res.status(403).json({ error: 'csrf_token_invalid' });
    const confirmationId = routeParam(req, 'confirmationId');
    if (!confirmationId) return res.status(400).json({ error: 'confirmation_id_required' });
    const body = objectBody(req.body);
    if (body.approved !== true) return res.status(400).json({ error: 'explicit_web_approval_required' });

    const approval = await prisma.transaction(async (tx) => {
      await lockCheckout(tx, browserReq.userId);
      const confirmation = await tx.orm.public.OrderConfirmation
        .where({ id: confirmationId, userId: browserReq.userId, status: 'PENDING', usedAt: null })
        .where((row) => row.expiresAt.gt(new Date()))
        .first();
      if (!confirmation) throw Object.assign(new Error('confirmation_not_found_expired_or_used'), { status: 409 });
      if (!confirmation.requiresAdditionalConfirmation) throw Object.assign(new Error('additional_approval_not_required'), { status: 409 });
      const db = tx.orm.public;
      const cart = await db.Cart.where({ userId: browserReq.userId }).first();
      const profile = await db.Profile.where({ userId: browserReq.userId }).first();
      const address = await db.Address.where({ userId: browserReq.userId, archivedAt: null, isDefault: true }).first();
      if (!address || address.id !== confirmation.addressId || address.version !== confirmation.addressVersion ||
          profile?.version !== confirmation.profileVersion || cart?.version !== confirmation.cartVersion) {
        throw Object.assign(new Error('checkout_snapshot_changed_preview_again'), { status: 409 });
      }
      const highValueAcknowledged = confirmation.total > 2000;
      if (highValueAcknowledged && body.acknowledgeOver2000 !== true) {
        throw Object.assign(new Error('explicit_high_value_acknowledgement_required'), { status: 400 });
      }
      const existing = await tx.orm.public.ConfirmationApproval.where({ confirmationId }).first();
      if (existing) {
        if (existing.userId !== browserReq.userId || existing.source !== 'twiggy_web') {
          throw Object.assign(new Error('approval_already_recorded'), { status: 409 });
        }
        return existing;
      }
      return tx.orm.public.ConfirmationApproval.create({
        confirmationId,
        userId: browserReq.userId,
        approvedBy: browserReq.userId,
        source: 'twiggy_web',
        highValueAcknowledgedAt: highValueAcknowledged ? new Date() : null,
      });
    });
    res.json({ confirmationId, approved: true, source: approval.source });
  } catch (error) {
    next(error);
  }
});

app.post('/api/orders', authenticate, async (req, res, next) => {
  try {
    const userId = (req as AuthRequest).userId;
    const confirmationId = stringValue(objectBody(req.body).confirmationId);
    if (!confirmationId) return res.status(400).json({ error: 'confirmationId_required' });
    const result = await prisma.transaction(async (tx) => {
      await lockCheckout(tx, userId);
      const requestHash = createHash('sha256').update(`${userId}:place_order:${confirmationId}`).digest('hex');
      const priorAttempt = await tx.orm.public.IdempotencyRecord
        .where({ userId, operation: 'place_order', key: confirmationId })
        .first();
      if (priorAttempt) {
        if (priorAttempt.requestHash !== requestHash || priorAttempt.status !== 'COMPLETED' || !priorAttempt.orderId) {
          throw Object.assign(new Error('idempotency_key_conflict_or_incomplete'), { status: 409 });
        }
        const priorOrder = await tx.orm.public.Order.where({ id: priorAttempt.orderId, userId })
          .include('items')
          .include('events', (events) => events.orderBy((event) => event.createdAt.asc()))
          .first();
        if (!priorOrder) throw Object.assign(new Error('idempotent_order_record_inconsistent'), { status: 409 });
        return { order: priorOrder, replayed: true };
      }
      const confirmation = await tx.orm.public.OrderConfirmation.where({ id: confirmationId, userId }).first();
      if (confirmation?.orderId) {
        const priorOrder = await tx.orm.public.Order.where({ id: confirmation.orderId, userId })
          .include('items')
          .include('events', (events) => events.orderBy((event) => event.createdAt.asc()))
          .first();
        if (priorOrder) return { order: priorOrder, replayed: true };
      }
      if (!confirmation || confirmation.status !== 'PENDING' || confirmation.usedAt || confirmation.expiresAt <= new Date()) throw Object.assign(new Error('confirmation_invalid_expired_or_used'), { status: 409 });
      if (confirmation.requiresAdditionalConfirmation) {
        const approval = await tx.orm.public.ConfirmationApproval.where({ confirmationId, userId, source: 'twiggy_web' }).first();
        if (!approval || (confirmation.total > 2000 && !approval.highValueAcknowledgedAt)) {
          throw Object.assign(new Error('trusted_web_approval_required'), { status: 409 });
        }
      }
      const cart = await tx.orm.public.Cart.where({ userId })
        .include('items', (items) => items.include('dish', (dish) => dish.include('allergenFacts').include('restaurant', (restaurant) => restaurant.include('hours'))))
        .first();
      const profile = await tx.orm.public.Profile.where({ userId }).first();
      if (!cart?.items.length || !profile) throw Object.assign(new Error('cart_or_profile_missing'), { status: 409 });
      const address = confirmation.addressId
        ? await tx.orm.public.Address.where({ id: confirmation.addressId, userId, archivedAt: null, isDefault: true }).first()
        : null;
      if (!address || confirmation.addressVersion !== address.version || confirmation.profileVersion !== profile.version) {
        throw Object.assign(new Error('profile_or_address_changed_preview_again'), { status: 409 });
      }
      const cartItems = cart.items.filter(hasDish);
      if (cartItems.length !== cart.items.length) throw Object.assign(new Error('cart_has_unavailable_dish'), { status: 409 });
      if (cart.version !== confirmation.cartVersion || cartFingerprint(cart) !== confirmation.cartHash) throw Object.assign(new Error('cart_changed_preview_again'), { status: 409 });
      if (address.city !== profile.city || cartItems.some(item => item.dish.restaurant.city !== address.city)) throw Object.assign(new Error('delivery_city_mismatch'), { status: 409 });
      const restaurantId = cartItems[0].dish.restaurantId;
      if (cartItems.some((item) => item.dish.restaurantId !== restaurantId)) throw Object.assign(new Error('cart_can_contain_one_restaurant_only'), { status: 409 });
      if (cartItems.some((item) => item.priceEach !== item.dish.price)) throw Object.assign(new Error('cart_prices_changed_preview_again'), { status: 409 });
      for (const item of cartItems) {
        if (!restaurantCanTakeOrders(item.dish.restaurant)) throw Object.assign(new Error('restaurant_closed_preview_again'), { status: 409 });
        if (dishPolicyIssue(profile, item.dish)) throw Object.assign(new Error('cart_policy_changed_preview_again'), { status: 409 });
      }
      const consumed = await tx.orm.public.OrderConfirmation
        .where({ id: confirmationId, userId, usedAt: null })
        .where((row) => row.expiresAt.gt(new Date()))
        .updateAndCount({ usedAt: new Date() });
      if (!consumed) {
        const racedAttempt = await tx.orm.public.IdempotencyRecord
          .where({ userId, operation: 'place_order', key: confirmationId, requestHash, status: 'COMPLETED' })
          .first();
        if (racedAttempt?.orderId) {
          const priorOrder = await tx.orm.public.Order.where({ id: racedAttempt.orderId, userId })
            .include('items')
            .include('events', (events) => events.orderBy((event) => event.createdAt.asc()))
            .first();
          if (priorOrder) return { order: priorOrder, replayed: true };
        }
        throw Object.assign(new Error('confirmation_already_used'), { status: 409 });
      }
      const total = cartItems.reduce((sum, item) => sum + item.priceEach * item.quantity, 0);
      const eta = Math.max(...cartItems.map((item) => deliveryEstimate(item.dish.restaurant, profile, item.dish.prepMinutes, address).totalMinutes));
      checkLimits(cart.constraints,cartItems,total,eta);
      const savedSnapshot = confirmation.snapshot;
      if (total !== confirmation.total || !savedSnapshot || typeof savedSnapshot !== 'object' || Array.isArray(savedSnapshot) ||
        (savedSnapshot as { deliveryEtaMinutes?: unknown }).deliveryEtaMinutes !== eta) {
        throw Object.assign(new Error('checkout_snapshot_changed_preview_again'), { status: 409 });
      }
      const addressSnapshot = {
        id: address.id,
        version: address.version,
        label: address.label,
        addressText: address.addressText,
        city: address.city,
        latitude: address.latitude,
        longitude: address.longitude,
      };
      const order = await tx.orm.public.Order.create({
        userId,
        restaurantId,
        addressId: address.id,
        addressSnapshot,
        total,
        deliveryEtaMin: eta,
      });
      await tx.orm.public.OrderItem.createAll(cartItems.map((item) => ({
        orderId: order.id,
        dishId: item.dishId,
        dishName: item.dish.name,
        restaurantId: item.dish.restaurantId,
        quantity: item.quantity,
        priceEach: item.priceEach,
        vegTypeSnapshot: item.dish.vegType,
        lineTotal: item.priceEach * item.quantity,
        allergenFactsSnapshot: item.dish.allergenFacts ?? [],
      })));
      await tx.orm.public.OrderStatusEvent.create({ orderId: order.id, from: null, to: 'PLACED' });
      await tx.orm.public.IdempotencyRecord.create({
        userId,
        operation: 'place_order',
        key: confirmationId,
        requestHash,
        orderId: order.id,
        response: { orderId: order.id },
        status: 'COMPLETED',
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
      await tx.orm.public.CartItem.where({ cartId: cart.id }).deleteAndCount();
      await tx.orm.public.Cart.where({ id: cart.id }).updateFirst((row, { fns }) => ({ restaurantId: null, constraints:{}, version: fns.add(row.version, 1) }));
      await tx.orm.public.OrderConfirmation.where({ id: confirmationId }).updateFirst({ orderId: order.id, status: 'CONSUMED' });
      const placedOrder = await tx.orm.public.Order.where({ id: order.id })
        .include('items')
        .include('events', (events) => events.orderBy((event) => event.createdAt.asc()))
        .first();
      return { order: placedOrder, replayed: false };
    });
    res.status(result.replayed ? 200 : 201).json(result.order);
  } catch (error) {
    next(error);
  }
});

app.get('/api/orders/:orderId/events', authenticateBrowserSession, async (req, res, next) => {
  const { userId, browserSessionId } = req as BrowserAuthRequest;
  const id = routeParam(req, 'orderId');
  if (!id) return res.sendStatus(400);
  const db = prisma.orm.public;
  const read = () => db.Order.where({ id, userId }).include('items')
    .include('events', e => e.orderBy(row => row.createdAt.asc())).first();
  try {
    if (!await db.Order.where({ id, userId }).first()) return res.sendStatus(404);
    beginEventStream(res);
    let previous = '';
    let queue = Promise.resolve();
    const push = () => {
      queue = queue.then(async () => {
        if (res.destroyed || res.writableEnded) return;
        const session = await db.Session.where({ id: browserSessionId, userId, revokedAt: null }).first();
        if (!session || session.expiresAt <= new Date()) { res.end(); return; }
        const order = await read();
        if (!order) { res.end(); return; }
        if (order.status !== previous) {
          previous = order.status;
          sendEvent(res, 'order', order);
        }
        if (['CANCELLED', 'DELIVERED'].includes(order.status)) res.end();
      }).catch(() => { res.end(); });
    };
    orderChanges.on(id, push);
    // Also reconcile changes committed by a different API worker.
    const reconcile = setInterval(push, 30000);
    res.once('close', () => { clearInterval(reconcile); orderChanges.off(id, push); });
    push();
  } catch (error) { next(error); }
});

app.get('/api/orders/:orderId', authenticate, async (req, res, next) => {
  try {
    const orderId = routeParam(req, 'orderId');
    if (!orderId) return res.status(400).json({ error: 'order_id_required' });
    const order = await prisma.orm.public.Order.where({ id: orderId, userId: (req as AuthRequest).userId })
      .include('items')
      .include('events', (events) => events.orderBy((event) => event.createdAt.asc()))
      .first();
    if (!order) return res.status(404).json({ error: 'order_not_found' });
    res.json(order);
  } catch (error) {
    next(error);
  }
});

app.post('/api/orders/:orderId/cancel', authenticate, async (req, res, next) => {
  try {
    const userId = (req as AuthRequest).userId;
    const orderId = routeParam(req, 'orderId');
    if (!orderId) return res.status(400).json({ error: 'order_id_required' });
    const result = await prisma.transaction(async (tx) => {
      const order = await tx.orm.public.Order.where({ id: orderId, userId }).first();
      if (!order) throw Object.assign(new Error('order_not_found'), { status: 404 });
      if (order.status !== 'PLACED' && order.status !== 'ACCEPTED') throw Object.assign(new Error('order_can_no_longer_be_cancelled'), { status: 409 });
      const changed = await tx.orm.public.Order.where({ id: order.id, userId, status: order.status }).updateAndCount({ status: 'CANCELLED' });
      if (!changed) throw Object.assign(new Error('order_can_no_longer_be_cancelled'), { status: 409 });
      await tx.orm.public.OrderStatusEvent.create({ orderId: order.id, from: order.status, to: 'CANCELLED' });
      return tx.orm.public.Order.where({ id: order.id })
        .include('items')
        .include('events', (events) => events.orderBy((event) => event.createdAt.asc()))
        .first();
    });
    orderChanges.emit(orderId);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/mcp', async (req, res, next) => {
  try { await handleMcpRequest(req, res); }
  catch (error) { next(error); }
});
app.post('/api/genie/chat', authenticate, async (req, res, next) => {
  let turnMessageId: string | undefined;
  let turnUserId: string | undefined;
  let turnMetadata: Record<string, unknown> = {};
  let streamStarted = false;
  try {
    const body = objectBody(req.body);
    const streamRequested = body.stream === true;
    if (!Array.isArray(body.messages)) return res.status(400).json({ error: 'messages_array_required' });
    const messages = body.messages.filter((value): value is { role: 'user' | 'assistant'; content: string } => {
      const message = objectBody(value);
      return (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string' && message.content.length <= 4000;
    });
    if (messages.length !== body.messages.length || !messages.length) return res.status(400).json({ error: 'messages_must_have_valid_role_and_content' });
    const auth = /^Bearer\s+(.+)$/i.exec(req.header('authorization') ?? '');
    if (!auth) return res.status(401).json({ error: 'missing_bearer_token' });
    const userId = (req as AuthRequest).userId;
    const suppliedTurnId = stringValue(body.turnId);
    if (suppliedTurnId && !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(suppliedTurnId)) return res.status(400).json({ error: 'turn_id_must_be_uuid' });
    const turnId = suppliedTurnId ?? randomUUID();
    if(messages.at(-1)?.role!=='user')return res.status(400).json({error:'user_message_required'});
    const latest = messages.at(-1)?.content ?? '';
    const requestHash = createHash('sha256').update(JSON.stringify({ messages, approvedConfirmationId: stringValue(body.approvedConfirmationId) ?? null })).digest('hex');
    let turn = await prisma.orm.public.Message.where({ id: turnId, userId }).first();
    let sequenceNo: number;
    if (turn) {
      const existingMetadata = objectBody(turn.metadata);
      if (existingMetadata.requestHash !== requestHash) return res.status(409).json({ error: 'turn_id_reused_with_different_request' });
      turnMessageId = turn.id;
      turnUserId = userId;
      turnMetadata = existingMetadata;
      const savedResult = existingMetadata.result;
      if (['PREVIEW_READY', 'PLACED', 'NEEDS_CLARIFICATION', 'NO_MATCH', 'COMPLETE'].includes(turn.status) && savedResult) {
        const resumed = { ...objectBody(savedResult), turnId, conversationId: turn.conversationId, resumed: true };
        if (streamRequested) {
          beginEventStream(res);
          streamStarted = true;
          sendEvent(res, 'result', resumed);
          return res.end();
        }
        return res.json(resumed);
      }
      sequenceNo = turn.sequenceNo;
    } else {
      const requestedConversationId = stringValue(body.conversationId);
      try {
        turn = await prisma.transaction(async (tx) => {
          let conversationId = requestedConversationId;
          if (conversationId) {
            const owned = await tx.orm.public.Conversation.where({ id: conversationId, userId, archivedAt: null }).first();
            if (!owned) throw Object.assign(new Error('conversation_not_found'), { status: 404 });
            await tx.orm.public.Conversation.where({ id: conversationId, userId }).updateFirst({ updatedAt: new Date() });
          } else {
            const conversation = await tx.orm.public.Conversation.create({ userId, title: latest.slice(0, 100) });
            conversationId = conversation.id;
          }
          const conversationMessages = await tx.orm.public.Message.where({ conversationId }).all();
          const nextSequence = conversationMessages.reduce((max, item) => Math.max(max, item.sequenceNo), 0) + 1;
          return tx.orm.public.Message.create({
            id: turnId,
            conversationId,
            userId,
            sequenceNo: nextSequence,
            role: 'user',
            content: latest,
            status: 'RECEIVED',
            metadata: { requestHash },
          });
        });
      } catch (error) {
        const racedTurn = await prisma.orm.public.Message.where({ id: turnId, userId }).first();
        if (!racedTurn) throw error;
        const racedMetadata = objectBody(racedTurn.metadata);
        if (racedMetadata.requestHash !== requestHash) return res.status(409).json({ error: 'turn_id_reused_with_different_request' });
        turn = racedTurn;
        turnMetadata = racedMetadata;
      }
      sequenceNo = turn.sequenceNo;
      turnMessageId = turn.id;
      turnUserId = userId;
      turnMetadata = objectBody(turn.metadata);
    }
    const activeStates = ['PLANNING', 'PLANNED', 'EXECUTING'];
    const claimNow = new Date();
    let claim = prisma.orm.public.Message.where({ id: turnId, userId, status: turn!.status });
    if (activeStates.includes(turn!.status)) {
      if (turn!.completedAt && turn!.completedAt > claimNow) {
        return res.status(409).json({ error: 'turn_already_running', turnId, conversationId: turn!.conversationId, retryAfterMs: turn!.completedAt.getTime() - claimNow.getTime() });
      }
      claim = turn!.completedAt
        ? claim.where((row) => row.completedAt.lt(claimNow))
        : claim.where({ completedAt: null });
    }
    const claimed = await claim.updateAndCount({ status: 'PLANNING', completedAt: new Date(Date.now() + TURN_LEASE_MS) });
    if (!claimed) return res.status(409).json({ error: 'turn_already_running', turnId, conversationId: turn!.conversationId, retryAfterMs: TURN_LEASE_MS });
    const saveTurn = async (status: string, metadata: Record<string, unknown>, active = false) => {
      turnMetadata = metadata;
      await prisma.orm.public.Message.where({ id: turnId, userId }).updateFirst({
        status,
        metadata: JSON.parse(JSON.stringify(metadata)) as never,
        completedAt: new Date(Date.now() + (active ? TURN_LEASE_MS : 0)),
      });
    };
    const approvedConfirmationId = stringValue(body.approvedConfirmationId);
    const savedPlan = turnMetadata.plan;
    let persistedSteps = Array.isArray(turnMetadata.steps) ? [...turnMetadata.steps] : [];
    if (streamRequested) {
      beginEventStream(res);
      streamStarted = true;
      sendEvent(res, 'start', { turnId, conversationId: turn!.conversationId });
    }
    const profile=await prisma.orm.public.Profile.where({userId}).first();
    if(!profile)throw Object.assign(new Error('profile_not_found'),{status:404});
    const previous=await prisma.orm.public.Message.where({userId,conversationId:turn!.conversationId,role:'user'}).where(row=>row.sequenceNo.lt(sequenceNo)).orderBy(row=>row.sequenceNo.desc()).limit(12).all();
    const result = await runGenieChat({
      profile:{city:profile.city,diet:profile.diet,allergens:(profile.allergens??[]).filter((a):a is string=>!!a)},
      prior:previous.map(m=>({text:m.content,state:m.status,result:objectBody(objectBody(m.metadata).result)})),
      token: auth[1],
      messages,
      turnId,
      approvedConfirmationId,
      ...(savedPlan ? { savedPlan } : {}),
      ...(persistedSteps.length ? { savedSteps: persistedSteps } : {}),
      onPlan: async (plan) => {
        await saveTurn('PLANNED', { ...turnMetadata, plan }, true);
        if (streamRequested) sendEvent(res, 'plan', { plan });
      },
      onExecutionStart: async () => {
        await saveTurn('EXECUTING', turnMetadata, true);
        if (streamRequested) sendEvent(res, 'status', { state: 'EXECUTING' });
      },
      onToolCall: async (step) => {
        const savedStatus = step.status === 'SUCCESS' ? 'success' : step.status === 'FAILED' ? 'error' : 'running';
        const record = {
          callIndex: step.callIndex,
          requestHash: step.requestHash,
          name: step.name,
          arguments: step.arguments,
          status: savedStatus,
          ...(step.result === undefined ? {} : { result: step.result }),
        };
        persistedSteps = [...persistedSteps.filter((item) => objectBody(item).callIndex !== step.callIndex), record];
        await saveTurn('EXECUTING', { ...turnMetadata, steps: persistedSteps }, true);
        const jsonArguments = JSON.parse(JSON.stringify(step.arguments)) as never;
        const jsonResult = step.result === undefined ? null : JSON.parse(JSON.stringify(step.result)) as never;
        await prisma.orm.public.ToolCallEvent.upsert({
          create: {
            messageId: turnId,
            conversationId: turn!.conversationId,
            userId,
            callIndex: step.callIndex,
            toolName: step.name,
            status: step.status,
            arguments: jsonArguments,
            resultSummary: jsonResult,
            completedAt: step.status === 'RUNNING' ? null : new Date(),
          },
          update: {
            status: step.status,
            arguments: jsonArguments,
            resultSummary: jsonResult,
            completedAt: step.status === 'RUNNING' ? null : new Date(),
          },
          conflictOn: ['messageId', 'callIndex'],
        });
        if (streamRequested) sendEvent(res, 'tool', step);
      },
    });
    const status = result.placedOrder ? 'PLACED'
      : result.pendingConfirmation ? 'PREVIEW_READY'
        : result.trace.some((call) => call.status === 'error') ? 'FAILED'
        : result.outcome ? result.outcome
        : result.reply.endsWith('?') ? 'NEEDS_CLARIFICATION' : 'COMPLETE';
    const response = { ...result, turnId, conversationId: turn?.conversationId, state: status };
    const assistantMetadata = JSON.parse(JSON.stringify({ turnId, trace: result.trace, pendingConfirmationId: result.pendingConfirmation?.confirmationId ?? null })) as never;
    const existingAssistant = await prisma.orm.public.Message.where({ conversationId: turn!.conversationId, sequenceNo: sequenceNo + 1 }).first();
    if (existingAssistant && objectBody(existingAssistant.metadata).turnId !== turnId) {
      await saveTurn('FAILED', { ...turnMetadata, errorType: 'execution', errorCode: 'conversation_sequence_conflict' });
      return res.status(409).json({ error: 'conversation_sequence_conflict', turnId, conversationId: turn!.conversationId });
    }
    if (existingAssistant) {
      await prisma.orm.public.Message.where({ id: existingAssistant.id, userId }).updateFirst({ content: result.reply, status, metadata: assistantMetadata, completedAt: new Date() });
    } else {
      await prisma.orm.public.Message.create({
        conversationId: turn!.conversationId,
        userId,
        sequenceNo: sequenceNo + 1,
        role: 'assistant',
        content: result.reply,
        status,
        metadata: assistantMetadata,
        completedAt: new Date(),
      });
    }
    await saveTurn(status, { ...turnMetadata, result: response, completedAt: new Date().toISOString() });
    if (streamRequested) {
      // Replies come from validated commerce results, not raw planner output.
      // Opt-in text frames keep the original result contract for existing clients.
      if (body.streamText === true) {
        for (const text of result.reply.match(/.{1,36}(?:\s|$)|.{1,36}/gsu) ?? []) {
          if (res.destroyed || res.writableEnded) break;
          sendEvent(res, 'delta', { text });
          await new Promise<void>(resolve => setTimeout(resolve, 24));
        }
      }
      sendEvent(res, 'result', response);
      res.end();
    } else {
      res.json(response);
    }
  } catch (error) {
    const rawCode = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
    if (turnMessageId && turnUserId) {
      const provider = rawCode.startsWith('LLM_');
      const metadata = { ...turnMetadata, errorType: provider ? 'provider' : 'execution', errorCode: rawCode || 'unknown', errorMessage: error instanceof Error ? error.message : 'unknown' };
      await prisma.orm.public.Message.where({ id: turnMessageId, userId: turnUserId }).updateFirst({
        status: provider ? 'PROVIDER_ERROR' : 'FAILED',
        metadata,
        completedAt: new Date(),
      }).catch(() => undefined);
    }
    if (streamStarted) {
      const streamError = rawCode === 'LLM_RATE_LIMITED' ? 'agent_provider_rate_limited'
        : rawCode === 'LLM_TIMEOUT' ? 'agent_provider_timeout'
          : rawCode === 'LLM_UNAVAILABLE' ? 'agent_provider_unavailable'
            : rawCode === 'LLM_QUEUE_FULL' ? 'agent_queue_full'
              : rawCode === 'LLM_CIRCUIT_OPEN' ? 'agent_circuit_open'
                : rawCode === 'LLM_GATE_UNAVAILABLE' ? 'agent_limiter_unavailable'
                  : rawCode === 'LLM_PROVIDER_ERROR' ? 'agent_provider_error' : 'chat_request_failed';
      sendEvent(res, 'error', { error: streamError });
      return res.end();
    }
    next(error);
  }
});
app.get('/mcp', async (req, res, next) => {
  try { await handleMcpRequest(req, res); }
  catch (error) { next(error); }
});
app.delete('/mcp', async (req, res, next) => {
  try { await handleMcpRequest(req, res); }
  catch (error) { next(error); }
});

if (process.env.NODE_ENV === 'production') {
  const webRoot = resolve(process.cwd(), 'dist/web');
  app.use(express.static(webRoot, { index: false, maxAge: '1h' }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path === '/mcp' || req.path === '/health') return next();
    res.sendFile(resolve(webRoot, 'index.html'));
  });
}

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (typeof error === 'object' && error !== null && 'sqlState' in error && (error as { sqlState: unknown }).sqlState === '23505') {
    return res.status(409).json({ error: 'resource_conflict' });
  }
  const status = typeof error === 'object' && error !== null && 'status' in error ? Number((error as { status: unknown }).status) : 500;
  const message = error instanceof Error ? error.message : 'internal_error';
  if (status >= 500) console.error(error);
  const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : '';
  const publicMessage = status === 503 && code === 'LLM_RATE_LIMITED'
    ? 'agent_provider_rate_limited'
    : status === 503 && code === 'LLM_TIMEOUT'
      ? 'agent_provider_timeout'
    : status === 503 && code === 'LLM_UNAVAILABLE'
      ? 'agent_provider_unavailable'
    : status === 503 && code === 'LLM_QUEUE_FULL'
      ? 'agent_queue_full'
    : status === 503 && code === 'LLM_CIRCUIT_OPEN'
      ? 'agent_circuit_open'
    : status === 503 && code === 'LLM_GATE_UNAVAILABLE'
      ? 'agent_limiter_unavailable'
    : status === 502 && code === 'LLM_PROVIDER_ERROR'
      ? 'agent_provider_error'
      : status === 503
        ? 'agent_provider_not_configured'
        : status >= 500
          ? 'internal_error'
          : message;
  res.status(status).json({ error: publicMessage });
});

const port = Number(process.env.PORT ?? 3000);
startOrderSimulator();
app.listen(port, () => console.log(`Twiggy API listening on http://localhost:${port}`));
