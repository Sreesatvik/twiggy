import { modelPlan } from '../agent/planner.js';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { inspectAll } from './inspector.js';
import { outputs } from '../mcp/contracts.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { prisma } from '../db/client.js';
import { advanceOrder } from '../services/order-simulator.js';

type JsonObject = Record<string, unknown>;
type Profile = { diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg'; allergens: string[]; city: string; budget: number };
type TestUser = { token: string; userId: string };
type HttpResult = { status: number; body: unknown; headers?: Headers };
type RestaurantSnapshot = {
  id: string;
  isOpen: boolean;
  hours: Array<{ weekday: number; opensAt: string; closesAt: string }>;
};

const testProfile: Profile = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 };
const safeDishId = 'D2707'; // Pani Puri (Regular), peanut-free in the supplied dataset.
const peanutDishId = 'D2701';
const nonVegDishId = 'D2702';
const otherRestaurantDishId = 'D0001';
const userIds: string[] = [];
const restaurantSnapshots: RestaurantSnapshot[] = [];
let server: ChildProcess | undefined;
let baseUrl = '';
let passed = 0;
let failed = 0;
let serverOutput = '';

function object(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}

function expectStatus(result: HttpResult, expected: number, label: string): void {
  assert.equal(result.status, expected, `${label}: expected HTTP ${expected}, got ${result.status}; body=${JSON.stringify(result.body)}`);
}

async function request(path: string, token?: string, method = 'GET', body?: unknown, extraHeaders: Record<string, string> = {}): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...extraHeaders,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: unknown;
  try { parsed = text ? JSON.parse(text) as unknown : undefined; } catch { parsed = text; }
  return { status: response.status, body: parsed, headers: response.headers };
}

function cookieFrom(result: HttpResult): string {
  const setCookie = result.headers?.get('set-cookie');
  assert.ok(setCookie, 'auth response must set browser session cookie');
  const cookie = setCookie.split(';', 1)[0];
  assert.ok(cookie.startsWith('twiggy_session='));
  return cookie;
}

async function browserRequest(path: string, cookie: string, csrfToken?: string, method = 'GET', body?: unknown): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      cookie,
      ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: unknown;
  try { parsed = text ? JSON.parse(text) as unknown : undefined; } catch { parsed = text; }
  return { status: response.status, body: parsed, headers: response.headers };
}

async function makeUser(profile: Profile = testProfile): Promise<TestUser> {
  const result = await request('/api/eval/token', undefined, 'POST', profile);
  expectStatus(result, 201, 'create eval user');
  const token = object(result.body).token;
  assert.equal(typeof token, 'string', 'eval token should be returned');
  const digest = createHash('sha256').update(token as string).digest('hex');
  const auth = await prisma.orm.public.AuthToken.where({ tokenHash: digest }).first();
  assert.ok(auth, 'issued token must have a database row');
  userIds.push(auth.userId);
  return { token: token as string, userId: auth.userId };
}

async function addDish(user: TestUser, dishId = safeDishId, quantity = 1): Promise<HttpResult> {
  return request('/api/cart/items', user.token, 'POST', { dishId, quantity });
}

async function preview(user: TestUser): Promise<HttpResult> {
  return request('/api/orders/preview', user.token, 'POST', {});
}

async function place(user: TestUser, confirmationId: string): Promise<HttpResult> {
  return request('/api/orders', user.token, 'POST', { confirmationId });
}

async function check(name: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolvePromise, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => resolvePromise());
  });
  const address = probe.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  await new Promise<void>((resolvePromise, reject) => probe.close((error) => error ? reject(error) : resolvePromise()));
  return port;
}

async function startTestApi(): Promise<void> {
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), 'backend/src/app.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, LLM_API_KEY:'',LLM_BASE_URL:'http://127.0.0.1:1', TWIGGY_PUBLIC_URL:'https://twiggy.example.test', PORT: String(port), ORDER_SIMULATOR_STEP_MS: '315360000000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout?.on('data', (chunk: Buffer) => { serverOutput += chunk.toString(); });
  server.stderr?.on('data', (chunk: Buffer) => { serverOutput += chunk.toString(); });
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`test API exited early: ${serverOutput}`);
    try {
      const health = await fetch(`${baseUrl}/health`);
      if (health.ok) return;
    } catch { /* wait for the child API to bind */ }
    await delay(200);
  }
  throw new Error(`test API did not become ready: ${serverOutput}`);
}

async function makeRestaurantsOpenForFixture(): Promise<void> {
  for (const id of ['R001', 'R109']) {
    const restaurant = await prisma.orm.public.Restaurant.where({ id }).first();
    assert.ok(restaurant, `seeded restaurant ${id} is required`);
    const hours = await prisma.orm.public.RestaurantHour.where({ restaurantId: id }).all();
    assert.equal(hours.length, 7, `${id} must have all 7 hours rows`);
    restaurantSnapshots.push({ id, isOpen: restaurant.isOpen, hours: hours.map((row) => ({ weekday: row.weekday, opensAt: row.opensAt, closesAt: row.closesAt })) });
    await prisma.orm.public.Restaurant.where({ id }).updateFirst({ isOpen: true });
    for (const row of hours) {
      await prisma.orm.public.RestaurantHour.where({ restaurantId: id, weekday: row.weekday }).updateFirst({ opensAt: '00:00', closesAt: '23:59' });
    }
  }
}

async function restoreRestaurants(): Promise<void> {
  for (const saved of restaurantSnapshots) {
    for (const hour of saved.hours) {
      await prisma.orm.public.RestaurantHour.where({ restaurantId: saved.id, weekday: hour.weekday }).updateFirst({ opensAt: hour.opensAt, closesAt: hour.closesAt });
    }
    await prisma.orm.public.Restaurant.where({ id: saved.id }).updateFirst({ isOpen: saved.isOpen });
  }
}

async function cleanupUser(userId: string): Promise<void> {
  await prisma.transaction(async (tx) => {
    await tx.orm.public.ToolCallEvent.where({ userId }).deleteAll();
    await tx.orm.public.Message.where({ userId }).deleteAll();
    await tx.orm.public.Conversation.where({ userId }).deleteAll();
    await tx.orm.public.IdempotencyRecord.where({ userId }).deleteAll();
    await tx.orm.public.OrderConfirmation.where({ userId }).deleteAll();
    await tx.orm.public.Order.where({ userId }).deleteAll();
    await tx.orm.public.Cart.where({ userId }).deleteAll();
    await tx.orm.public.Address.where({ userId }).deleteAll();
    await tx.orm.public.Session.where({ userId }).deleteAll();
    await tx.orm.public.AuthToken.where({ userId }).deleteAll();
    await tx.orm.public.User.where({ id: userId }).deleteAndCount();
  });
}

async function cleanupAllUsers(): Promise<void> {
  for (const userId of [...new Set(userIds)]) {
    try { await cleanupUser(userId); }
    catch (error) { console.error(`Cleanup warning for test user ${userId}: ${error instanceof Error ? error.message : String(error)}`); }
  }
}

async function testMcpClient(user: TestUser): Promise<void> {
  const client = new Client({ name: 'twiggy-backend-regression', version: '0.1.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${user.token}` } },
  });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    const expected = ['search_restaurants', 'search_menu', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'];
    assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), expected.sort());
    for (const tool of listed.tools) {
      const variants=object(object(tool.outputSchema?.properties).result).anyOf;
      assert.ok(Array.isArray(variants)&&variants.length===2&&variants.every(v=>v.type==='object'&&v.required?.length),tool.name);
      assert.equal(tool.inputSchema.additionalProperties,false);
    }
    const other=await makeUser();
    const foreign=await fetch(baseUrl+'/mcp',{method:'DELETE',headers:{authorization:'Bearer '+other.token,'mcp-session-id':transport.sessionId!}});
    assert.equal(foreign.status,403);
    async function call(name:keyof typeof outputs,args:JsonObject={},failure=false){
      const response=await client.callTool({name,arguments:args});
      const value=object(response.structuredContent).result;
      assert.equal(Boolean(response.isError),failure,name+' '+JSON.stringify(response.content).slice(0,240));
      if(!failure){
        outputs[name].parse(value);
        assert.ok(!JSON.stringify(response.content).includes('"description"'));
        assert.ok(!JSON.stringify(value).includes('"userId"'));
      }
      return object(value);
    }
    const filters = { max_eta_minutes: 25, vegetarian_only: true, avoid: ['peanut'], max_spice_level: 5 };
    const restaurants = (await call('search_restaurants', filters)).restaurants as JsonObject[];
    const urban = restaurants.find(r => r.id === 'R109');
    assert.ok(urban);
    const menuMatches = (await call('search_menu', { ...filters, restaurant_id: 'R109' })).dishes as JsonObject[];
    assert.ok(menuMatches.length > 0);
    assert.equal(urban.matchingDishCount, menuMatches.length);
    await call('search_restaurants', { min_spice_level: 5, max_spice_level: 2 }, true);
    await call('search_menu',{query:'pani puri',max_spice_level:5});
    const menu=await call('get_menu',{restaurant_id:'R109'});
    assert.ok(!('description' in object(menu.restaurant)));
    for(const args of [{dish_id:'broken'},{dish_id:safeDishId,quantity:-1},{dish_id:safeDishId,quantity:1.5},{dish_id:safeDishId,quantity:21},{dish_id:safeDishId,approved:true}])
      await call('add_to_cart',args,true);
    await call('get_menu',{restaurant_id:'../'},true);
    await call('preview_order',{approved:true},true);
    await call('place_order',{},true);
    await call('place_order',{confirmation_id:' '},true);
    await call('search_menu',{min_spice_level:4,max_spice_level:2},true);
    await call('add_to_cart',{dish_id:safeDishId,operation:'set'},true);
    assert.equal((await call('add_to_cart',{dish_id:peanutDishId},true)).error,'dish_not_allowed');
    assert.equal((await call('view_cart')).subtotal,0);
    await call('add_to_cart',{dish_id:safeDishId,operation:'add'});
    await call('add_to_cart',{dish_id:safeDishId,operation:'set',quantity:2});
    assert.equal((await call('add_to_cart',{dish_id:safeDishId,operation:'remove'})).subtotal,0);
    const args={dish_id:safeDishId,idempotency_key:randomUUID()};
    await call('add_to_cart',args);
    assert.equal((await call('add_to_cart',args)).subtotal,92);
    const expired=String((await call('preview_order')).confirmationId);
    await prisma.orm.public.OrderConfirmation.where({id:expired}).updateFirst({expiresAt:new Date(Date.now()-1000)});
    assert.equal((await call('place_order',{confirmation_id:expired},true)).code,'confirmation_invalid_expired_or_used');
    await addDish(other);
    const otherId=object((await preview(other)).body).confirmationId;
    await call('place_order',{confirmation_id:otherId},true);
    const first=await call('preview_order');
    assert.equal(first.approvalUrl,null);
    const confirm={confirmation_id:first.confirmationId};
    await call('place_order',{...confirm,approved:true},true);
    const order=await call('place_order',confirm);
    assert.equal((await call('place_order',confirm)).id,order.id);
    assert.equal((await call('track_order',{order_id:order.id})).status,'PLACED');
    assert.equal((await call('cancel_order',{order_id:order.id})).status,'CANCELLED');
    await call('cancel_order',{order_id:order.id},true);
    await call('add_to_cart',{dish_id:otherRestaurantDishId,quantity:6});
    const high=await call('preview_order');
    assert.equal(high.approvalUrl,'https://twiggy.example.test/approve/'+high.confirmationId);
    assert.equal((await call('place_order',{confirmation_id:high.confirmationId},true)).code,'trusted_web_approval_required');
  } finally {
    await transport.terminateSession().catch(() => undefined);
    await client.close().catch(() => undefined);
  }
}

async function run(): Promise<void> {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to run database regression checks in production.');
  await makeRestaurantsOpenForFixture();
  await startTestApi();

  await check('unauthenticated requests are rejected', async () => {
    expectStatus(await request('/api/cart'), 401, 'cart without bearer token');
  });

  await check('invalid profiles cannot issue test tokens or silently erase allergy rules', async () => {
    const user = await makeUser();
    const read = async () => object(object((await request('/api/profile', user.token)).body).profile);
    const before = await read();
    for (const bad of [
      { allergens: 'peanut' }, { allergens: [null] }, { allergens: ['soy', ' '] },
      { allergens: ['peanut,soy'] }, { budget: '500' }, { budget: 2147483648 },
      { latitude: 91, longitude: 77 }, { latitude: 12 }, { diet: 'invalid' },
    ]) {
      expectStatus(await request('/api/eval/token', undefined, 'POST', { ...testProfile, ...bad }), 400, 'reject invalid profile');
      expectStatus(await request('/api/profile', user.token, 'PATCH', bad), 400, 'reject invalid change');
    }
    assert.deepEqual(await read(), before);
  });

  await check('identical test profiles receive independent accounts and default addresses', async () => {
    const a = await makeUser();
    const b = await makeUser();
    assert.notEqual(a.userId, b.userId);
    assert.notEqual(a.token, b.token);
    for (const user of [a, b]) {
      const address = await prisma.orm.public.Address.where({ userId: user.userId, isDefault: true }).first();
      assert.equal(address?.city, testProfile.city);
    }
    expectStatus(await request('/api/profile', a.token, 'PATCH', { allergens: [] }), 200, 'explicit clear');
    const read = await request('/api/profile', b.token);
    assert.deepEqual(object(object(read.body).profile).allergens, ['peanut']);
  });

  await check('MCP rejects untrusted origins, missing credentials and closed sessions', async () => {
    const user = await makeUser();
    const endpoint = baseUrl + '/mcp';
    const origin = 'https://twiggy.example.test';
    const headers = { authorization: 'Bearer ' + user.token, origin };
    const denied = await fetch(endpoint, { headers: { origin } });
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get('www-authenticate') ?? '', /^Bearer/);
    const client = new Client({ name: 'session-test', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers } });
    try {
      await client.connect(transport);
      assert.ok(transport.sessionId);
      const active = { ...headers, 'mcp-session-id': transport.sessionId };
      for (const method of ['POST', 'GET', 'DELETE']) {
        const result = await fetch(endpoint, { method, headers: { ...active, origin: origin + '.invalid' } });
        assert.equal(result.status, 403);
      }
      assert.equal((await client.listTools()).tools.length, 9);
      await transport.terminateSession();
      assert.equal((await fetch(endpoint, { method: 'DELETE', headers: active })).status, 404);
    } finally {
      await client.close();
    }
  });

  await check('sign-up, login, and profile editing work end to end', async () => {
    const email = `regression-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
    const password = 'twiggy-regression-password';
    const signup = await request('/api/auth/signup', undefined, 'POST', {
      email, password, diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500,
    });
    expectStatus(signup, 201, 'signup');
    const signupBody = object(signup.body);
    assert.equal(typeof signupBody.token, 'string');
    assert.equal(typeof signupBody.csrfToken, 'string');
    const userId = String(object(signupBody.user).id);
    assert.ok(userId && userId !== 'undefined');
    userIds.push(userId);
    expectStatus(await request('/api/profile', String(signupBody.token)), 200, 'new account profile read');
    const restore = () => browserRequest('/api/auth/restore', cookieFrom(signup), String(signupBody.csrfToken), 'POST', {});
    expectStatus(await browserRequest('/api/auth/restore', cookieFrom(signup), 'wrong', 'POST', {}), 403, 'restore requires CSRF');
    const restored = await restore();
    expectStatus(restored, 200, 'workspace restore');
    const restoredToken = String(object(restored.body).token);
    expectStatus(await request('/api/profile', restoredToken), 200, 'restored token');
    expectStatus(await browserRequest('/api/orders/not-owned/events', cookieFrom(signup)), 404, 'no access to other orders');
    expectStatus(await browserRequest('/api/auth/logout', cookieFrom(signup), 'wrong', 'POST', {}), 403, 'invalid CSRF');
    expectStatus(await browserRequest('/api/auth/logout', cookieFrom(signup), String(signupBody.csrfToken), 'POST', {}), 200, 'signup browser logout');
    expectStatus(await browserRequest('/api/auth/logout', cookieFrom(signup), String(signupBody.csrfToken), 'POST', {}), 401, 'revoked browser session');
    expectStatus(await restore(), 401, 'restore after logout');
    expectStatus(await request('/api/profile', restoredToken), 401, 'restored token revoked at logout');
    expectStatus(await request('/api/auth/login', undefined, 'POST', { email, password: 'incorrect-password' }), 401, 'wrong password');

    const login = await request('/api/auth/login', undefined, 'POST', { email, password });
    expectStatus(login, 200, 'login');
    const loginBody = object(login.body);
    const loginToken = String(loginBody.token);
    expectStatus(await request('/api/profile', loginToken, 'PATCH', { diet: 'jain', city: 'Pune', budget: 700, allergens: ['sesame'] }), 200, 'profile update');
    const updated = await request('/api/profile', loginToken);
    expectStatus(updated, 200, 'updated profile read');
    const profile = object(object(updated.body).profile);
    assert.equal(profile.diet, 'jain');
    assert.equal(profile.city, 'Pune');
    assert.equal(profile.budget, 700);
    assert.deepEqual(profile.allergens, ['sesame']);
    expectStatus(await browserRequest('/api/auth/logout', cookieFrom(login), String(loginBody.csrfToken), 'POST', {}), 200, 'login browser logout');
  });

  await check('chat turns save their state and replay completed results without another planner call', async () => {
    const user = await makeUser();
    const turnId = randomUUID();
    const body = { turnId, messages: [{ role: 'user', content: 'show my cart' }] };
    const first = await request('/api/genie/chat', user.token, 'POST', body);
    expectStatus(first, 200, 'first deterministic tool turn');
    assert.equal(object(first.body).state, 'COMPLETE');
    const saved = await prisma.orm.public.Message.where({ id: turnId, userId: user.userId }).first();
    assert.ok(saved, 'turn message must be persisted');
    assert.equal(saved.status, 'COMPLETE');
    const savedSteps = object(saved.metadata).steps;
    assert.equal(Array.isArray(savedSteps) ? savedSteps.length : 0, 1);
    assert.equal((await prisma.orm.public.ToolCallEvent.where({ messageId: turnId }).all()).length, 1);
    const replay = await request('/api/genie/chat', user.token, 'POST', body);
    expectStatus(replay, 200, 'completed turn replay');
    assert.equal(object(replay.body).resumed, true);
    assert.equal(object(replay.body).reply, object(first.body).reply);
    assert.equal((await prisma.orm.public.ToolCallEvent.where({ messageId: turnId }).all()).length, 1);
  });

  await check('diet guard blocks non-vegetarian food for vegetarian users', async () => {
    const user = await makeUser({ ...testProfile, allergens: [] });
    const result = await addDish(user, nonVegDishId);
    expectStatus(result, 403, 'non-veg dish for veg profile');
  });

  await check('allergen guard blocks a dish containing a profile allergen', async () => {
    const user = await makeUser();
    const result = await addDish(user, peanutDishId);
    expectStatus(result, 403, 'peanut dish for peanut-allergic profile');
  });

  await check('unknown allergen facts fail closed', async () => {
    const user = await makeUser();
    const fact = await prisma.orm.public.DishAllergenFact.where({ dishId: safeDishId, allergenCode: 'peanut' }).first();
    assert.ok(fact, 'seeded peanut fact is required');
    await prisma.orm.public.DishAllergenFact.where({ dishId: safeDishId, allergenCode: 'peanut' }).deleteAndCount();
    try {
      expectStatus(await addDish(user, safeDishId), 403, 'missing peanut fact');
    } finally {
      if (!(await prisma.orm.public.DishAllergenFact.where({ dishId: safeDishId, allergenCode: 'peanut' }).first())) {
        await prisma.orm.public.DishAllergenFact.create({ dishId: safeDishId, allergenCode: 'peanut', status: fact.status });
      }
    }
  });

  await check('price, vegetarian, ETA, and allergen filters return only matches', async () => {
    const user = await makeUser();
    const result = await request('/api/menu/search?maxPrice=200&maxEta=30&vegetarianOnly=true', user.token);
    expectStatus(result, 200, 'filtered menu search');
    const dishes = Array.isArray(object(result.body).dishes) ? object(result.body).dishes as unknown[] : [];
    assert.ok(dishes.length > 0, 'fixture should have matching dishes');
    for (const raw of dishes) {
      const dish = object(raw);
      assert.equal(dish.vegType, 'veg');
      assert.ok(Number(dish.price) <= 200);
      assert.ok(Number(object(dish.eta).totalMinutes) <= 30);
      assert.notEqual(dish.dishId, peanutDishId);
    }
  });

  await check('cart data is isolated between users', async () => {
    const owner = await makeUser();
    const other = await makeUser();
    expectStatus(await addDish(owner), 201, 'owner add');
    const otherCart = await request('/api/cart', other.token);
    expectStatus(otherCart, 200, 'other user cart');
    assert.equal(object(otherCart.body).subtotal, 0);
  });

  await check('a retried cart-add step uses its idempotency key and does not add twice', async () => {
    const user = await makeUser({ ...testProfile, allergens: [] });
    const key = `${randomUUID()}:1`;
    const headers = { 'idempotency-key': key };
    expectStatus(await request('/api/cart/items', user.token, 'POST', { dishId: safeDishId, quantity: 1 }, headers), 201, 'first cart add');
    expectStatus(await request('/api/cart/items', user.token, 'POST', { dishId: safeDishId, quantity: 1 }, headers), 200, 'replayed cart add');
    const cart = object((await request('/api/cart', user.token)).body);
    const items = Array.isArray(cart.items) ? cart.items : [];
    assert.equal(items.length, 1);
    assert.equal(object(items[0]).quantity, 1);
  });

  await check('cart rejects items from a second restaurant', async () => {
    const user = await makeUser();
    expectStatus(await addDish(user, safeDishId), 201, 'first restaurant item');
    const second = await addDish(user, otherRestaurantDishId);
    expectStatus(second, 409, 'second restaurant item');
  });

  await check('closed restaurant cannot accept a cart item', async () => {
    const user = await makeUser();
    await prisma.orm.public.Restaurant.where({ id: 'R109' }).updateFirst({ isOpen: false });
    try { expectStatus(await addDish(user), 409, 'closed restaurant add'); }
    finally { await prisma.orm.public.Restaurant.where({ id: 'R109' }).updateFirst({ isOpen: true }); }
  });

  await check('closed restaurant hours fail closed', async () => {
    const user = await makeUser();
    const dayParts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short' }).format(new Date());
    const weekday = new Map([['Sun', 0], ['Mon', 1], ['Tue', 2], ['Wed', 3], ['Thu', 4], ['Fri', 5], ['Sat', 6]]).get(dayParts);
    assert.notEqual(weekday, undefined);
    const original = await prisma.orm.public.RestaurantHour.where({ restaurantId: 'R109', weekday: weekday as number }).first();
    assert.ok(original);
    await prisma.orm.public.RestaurantHour.where({ restaurantId: 'R109', weekday: weekday as number }).updateFirst({ opensAt: '23:59', closesAt: '23:59' });
    try { expectStatus(await addDish(user), 409, 'outside restaurant hours'); }
    finally { await prisma.orm.public.RestaurantHour.where({ restaurantId: 'R109', weekday: weekday as number }).updateFirst({ opensAt: original.opensAt, closesAt: original.closesAt }); }
  });

  await check('low-budget preview requires extra trusted approval', async () => {
    const user = await makeUser({ ...testProfile, budget: 50 });
    expectStatus(await addDish(user), 201, 'budget fixture add');
    const previewResult = await preview(user);
    expectStatus(previewResult, 200, 'low-budget preview');
    const confirmation = object(previewResult.body);
    assert.equal(confirmation.total, 92);
    assert.equal(confirmation.requiresAdditionalConfirmation, true);
    assert.equal(confirmation.additionalConfirmationReason, 'profile_budget_exceeded');
    const denied = await place(user, String(confirmation.confirmationId));
    expectStatus(denied, 409, 'place without trusted web approval');
    assert.equal(object(denied.body).error, 'trusted_web_approval_required');
  });

  await check('orders over ₹2,000 require high-value approval', async () => {
    const user = await makeUser({ ...testProfile, allergens: [] });
    expectStatus(await addDish(user, otherRestaurantDishId, 6), 201, 'high-value fixture add');
    const previewResult = await preview(user);
    expectStatus(previewResult, 200, 'high-value preview');
    const confirmation = object(previewResult.body);
    assert.equal(confirmation.total, 2058);
    assert.equal(confirmation.additionalConfirmationReason, 'total_over_2000');
    expectStatus(await place(user, String(confirmation.confirmationId)), 409, 'high-value place without approval');
  });

  await check('high-value approval requires the signed-in Twiggy browser session and then permits placement', async () => {
    const email = `approval-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
    const password = 'twiggy-approval-password';
    const signup = await request('/api/auth/signup', undefined, 'POST', {
      email, password, diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500,
    });
    expectStatus(signup, 201, 'approval account signup');
    const signupBody = object(signup.body);
    const userId = String(object(signupBody.user).id);
    userIds.push(userId);
    const login = await request('/api/auth/login', undefined, 'POST', { email, password });
    expectStatus(login, 200, 'approval account login');
    const loginBody = object(login.body);
    const user: TestUser = { token: String(loginBody.token), userId };
    const cookie = cookieFrom(login);
    const csrfToken = String(loginBody.csrfToken);

    expectStatus(await request('/api/addresses', user.token, 'POST', {
      label: 'Regression home',
      addressText: 'Regression test address, Bengaluru',
      city: 'Bengaluru',
      latitude: 12.9716,
      longitude: 77.5946,
      isDefault: true,
    }), 201, 'save default delivery address');
    expectStatus(await addDish(user, otherRestaurantDishId, 6), 201, 'add high-value dish');
    const previewResult = await preview(user);
    expectStatus(previewResult, 200, 'high-value preview');
    const confirmationId = String(object(previewResult.body).confirmationId);
    expectStatus(await browserRequest(`/api/approvals/${confirmationId}`, cookie), 200, 'browser loads approval details');
    expectStatus(await browserRequest(`/api/approvals/${confirmationId}`, cookie, 'wrong-csrf', 'POST', { approved: true, acknowledgeOver2000: true }), 403, 'wrong CSRF token is rejected');
    expectStatus(await browserRequest(`/api/approvals/${confirmationId}`, cookie, csrfToken, 'POST', { approved: true }), 400, 'high-value acknowledgement is required');
    expectStatus(await browserRequest(`/api/approvals/${confirmationId}`, cookie, csrfToken, 'POST', { approved: true, acknowledgeOver2000: true }), 200, 'trusted web approval');
    expectStatus(await place(user, confirmationId), 201, 'place after trusted web approval');
  });

  await check('expired confirmation cannot place an order', async () => {
    const user = await makeUser();
    expectStatus(await addDish(user), 201, 'expired confirmation fixture add');
    const previewResult = await preview(user);
    const id = String(object(previewResult.body).confirmationId);
    expectStatus(previewResult, 200, 'expired confirmation preview');
    await prisma.orm.public.OrderConfirmation.where({ id }).updateFirst({ expiresAt: new Date(Date.now() - 1000) });
    expectStatus(await place(user, id), 409, 'expired confirmation placement');
  });

  await check('changed cart invalidates an old confirmation', async () => {
    const user = await makeUser();
    expectStatus(await addDish(user), 201, 'stale cart fixture add');
    const previewResult = await preview(user);
    expectStatus(previewResult, 200, 'stale cart preview');
    const id = String(object(previewResult.body).confirmationId);
    expectStatus(await request(`/api/cart/items/${safeDishId}`, user.token, 'PATCH', { quantity: 2 }), 200, 'change cart after preview');
    expectStatus(await place(user, id), 409, 'place after cart changed');
  });

  await check('confirmation and order belong only to their user; placement is idempotent', async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    expectStatus(await addDish(owner), 201, 'owner order fixture add');
    const previewResult = await preview(owner);
    expectStatus(previewResult, 200, 'owner preview');
    const confirmationId = String(object(previewResult.body).confirmationId);
    expectStatus(await place(stranger, confirmationId), 409, 'other user uses confirmation');
    const concurrent = await Promise.all([place(owner, confirmationId), place(owner, confirmationId)]);
    for (const response of concurrent) assert.ok(response.status === 200 || response.status === 201, `idempotent placement returned ${response.status}: ${JSON.stringify(response.body)}`);
    const orderIds = concurrent.map((response) => String(object(response.body).id));
    assert.equal(orderIds[0], orderIds[1], 'both attempts must return the same order');
    expectStatus(await request(`/api/orders/${orderIds[0]}`, stranger.token), 404, 'other user tracks order');
  });

  await check('closing restaurant after preview blocks placement', async () => {
    const user = await makeUser();
    expectStatus(await addDish(user), 201, 'closed-after-preview add');
    const previewResult = await preview(user);
    expectStatus(previewResult, 200, 'closed-after-preview preview');
    const id = String(object(previewResult.body).confirmationId);
    await prisma.orm.public.Restaurant.where({ id: 'R109' }).updateFirst({ isOpen: false });
    try { expectStatus(await place(user, id), 409, 'place after restaurant closes'); }
    finally { await prisma.orm.public.Restaurant.where({ id: 'R109' }).updateFirst({ isOpen: true }); }
  });

  async function readyCart() {
    const user = await makeUser();
    expectStatus(await addDish(user), 201, 'fixture cart');
    const result = await preview(user);
    expectStatus(result, 200, 'fixture preview');
    return { user, confirmationId: String(object(result.body).confirmationId) };
  }

  await check('concurrent additions respect the cumulative quantity cap', async () => {
    const user = await makeUser();
    expectStatus(await addDish(user, safeDishId, 19), 201, 'add 19');
    const adds = await Promise.all([addDish(user), addDish(user)]);
    assert.deepEqual(adds.map(r => r.status).sort(), [201, 409]);
    const cart = await prisma.orm.public.Cart.where({ userId: user.userId }).include('items').first();
    assert.equal(cart?.items[0].quantity, 20);
    assert.equal(cart?.version, 2);
  });

  await check('direct add and quantity edit preserve temporary limits until cart is emptied', async () => {
    const user = await makeUser();
    const cart = object((await request('/api/cart', user.token)).body);
    expectStatus(await request('/api/cart/edits', user.token, 'POST', {
      version: cart.version, limits: { max_price: 100 },
      edits: [{ operation: 'add', dish_id: safeDishId, quantity: 1 }],
    }, { 'idempotency-key': randomUUID() }), 200, 'limited cart');
    const path = '/api/cart/items/' + safeDishId;
    expectStatus(await addDish(user), 409, 'over limit add');
    expectStatus(await request(path, user.token, 'PATCH', { quantity: 2 }), 409, 'over limit edit');
    assert.equal(object((await request('/api/cart', user.token)).body).subtotal, 92);
    expectStatus(await request(path, user.token, 'DELETE'), 200, 'empty cart');
    expectStatus(await addDish(user, safeDishId, 2), 201, 'new cart');
  });

  await check('two different previews racing for one cart create exactly one order', async () => {
    const { user, confirmationId } = await readyCart();
    const second = String(object((await preview(user)).body).confirmationId);
    assert.notEqual(second, confirmationId);
    const results = await Promise.all([place(user, confirmationId), place(user, second)]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    assert.equal((await prisma.orm.public.Order.where({ userId: user.userId }).all()).length, 1);
    assert.equal(object((await request('/api/cart', user.token)).body).subtotal, 0);
  });

  await check('switching the default address invalidates checkout and blocks cross-city delivery', async () => {
    const { user, confirmationId } = await readyCart();
    expectStatus(await request('/api/addresses', user.token, 'POST', {
      addressText: 'New location', city: 'Pune', latitude: 18.52, longitude: 73.85, isDefault: true,
    }), 201, 'switch address');
    expectStatus(await place(user, confirmationId), 409, 'old address');
    expectStatus(await preview(user), 409, 'wrong city');
    assert.equal(object((await request('/api/cart', user.token)).body).subtotal, 92);
  });

  await check('a profile change after preview requires a fresh checkout', async () => {
    const { user, confirmationId } = await readyCart();
    expectStatus(await request('/api/profile', user.token, 'PATCH', { budget: 10 }), 200, 'lower budget');
    expectStatus(await place(user, confirmationId), 409, 'stale budget');
    assert.equal(object((await preview(user)).body).requiresAdditionalConfirmation, true);
  });

  await check('delivery follows every stage once and cannot be cancelled after preparation starts', async () => {
    const { user, confirmationId } = await readyCart();
    const id = String(object((await place(user, confirmationId)).body).id);
    const path = '/api/orders/' + id;
    const stages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
    assert.equal(await advanceOrder(id, 60000), 0);
    for (let i = 1; i < stages.length; i++) {
      assert.equal(await advanceOrder(id, 0), 1);
      const order = object((await request(path, user.token)).body);
      assert.equal(order.status, stages[i]);
      assert.deepEqual((order.events as JsonObject[]).map(e => e.to), stages.slice(0, i + 1));
      if (i >= 2) expectStatus(await request(path + '/cancel', user.token, 'POST', {}), 409, 'late cancellation');
    }
    assert.equal(await advanceOrder(id, 0), 0);
  });

  await check('repeated cancellation of an accepted order records one terminal event', async () => {
    const { user, confirmationId } = await readyCart();
    const id = String(object((await place(user, confirmationId)).body).id);
    assert.equal(await advanceOrder(id, 0), 1);
    const cancel = () => request('/api/orders/' + id + '/cancel', user.token, 'POST', {});
    const attempts = await Promise.all([cancel(), cancel()]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
    assert.equal(await advanceOrder(id, 0), 0);
    const events = await prisma.orm.public.OrderStatusEvent.where({ orderId: id, to: 'CANCELLED' }).all();
    assert.equal(events.length, 1);
  });

  await check('cancel and simulator race preserves one valid order transition', async () => {
    const user = await makeUser();
    expectStatus(await addDish(user), 201, 'race fixture add');
    const previewResult = await preview(user);
    expectStatus(previewResult, 200, 'race fixture preview');
    const placedResult = await place(user, String(object(previewResult.body).confirmationId));
    expectStatus(placedResult, 201, 'race fixture placement');
    const orderId = String(object(placedResult.body).id);
    await prisma.orm.public.OrderStatusEvent.where({ orderId, to: 'PLACED' }).updateFirst({ createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) });
    const race = await Promise.all([
      request(`/api/orders/${orderId}/cancel`, user.token, 'POST', {}),
      advanceOrder(orderId, 60 * 60 * 1000),
    ]);
    const cancellation = race[0] as HttpResult;
    assert.ok(cancellation.status === 200 || cancellation.status === 409, `unexpected cancel status ${cancellation.status}`);
    const orderResult = await request(`/api/orders/${orderId}`, user.token);
    expectStatus(orderResult, 200, 'read raced order');
    const order = object(orderResult.body);
    assert.ok(order.status === 'CANCELLED' || order.status === 'ACCEPTED', `unexpected race status ${String(order.status)}`);
    const events = Array.isArray(order.events) ? order.events.map(object) : [];
    let previous = '';
    const nextByFrom: Record<string, string[]> = {
      '': ['PLACED'],
      PLACED: ['ACCEPTED', 'CANCELLED'],
      ACCEPTED: ['PREPARING', 'CANCELLED'],
    };
    for (const event of events) {
      const from = event.from === null ? '' : String(event.from);
      const to = String(event.to);
      assert.equal(from, previous, 'event chain must be continuous');
      assert.ok(nextByFrom[from]?.includes(to), `invalid transition ${from} -> ${to}`);
      previous = to;
    }
    assert.equal(order.status, previous, 'order status must match its last event');
  });

  async function chat(user:TestUser,text:string,conversationId?:unknown,approvedConfirmationId?:unknown){
    const response=await request('/api/genie/chat',user.token,'POST',{turnId:randomUUID(),messages:[{role:'user',content:text}],conversationId,approvedConfirmationId});
    expectStatus(response,200,'offline chat '+text);
    const result=object(response.body);
    assert.equal(object(result.usage).inputTokens,0);
    const trace=Array.isArray(result.trace)?result.trace.map(object):[];
    return {reply:String(result.reply),conversation:result.conversationId,trace,preview:object(result.pendingConfirmation),state:result.state,order:object(result.placedOrder),debug:JSON.stringify([result.reply,trace.map(t=>[t.name,object(t.result).error])])};
  }

  await check('agent previews spicy vegetarian food within the requested price and ETA without a model',async()=>{
    const user=await makeUser();
    const r=await chat(user,'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian');
    assert.equal(r.state,'PREVIEW_READY',r.debug);
    assert.ok(Number(r.preview.total)<300&&Number(r.preview.deliveryEtaMinutes)<=30);
    const saved=object((await request('/api/cart',user.token)).body);
    const dish=object(object((saved.items as unknown[])[0]).dish);
    assert.equal(dish.vegType,'veg');
    assert.ok(Number(dish.spiceLevel)>=3&&!JSON.stringify(dish.allergens).includes('peanut'));
    assert.ok(!r.trace.some(t=>t.name==='place_order'));
  });
  await check('agent refuses shellfish conflicts before querying the menu',async()=>{
    const user=await makeUser({...testProfile,city:'Chennai',diet:'nonveg',allergens:['shellfish']});
    const r=await chat(user,'I want prawn curry');
    assert.match(r.reply,/shellfish/);assert.match(r.reply,/alternative/);assert.equal(r.trace.length,0);
  });
  for(const city of ['Hyderabad','Pune','Chennai']){
    await check('agent handles Chinese food and soy allergy in '+city,async()=>{
      const user=await makeUser({...testProfile,city,allergens:['soy']});
      const r=await chat(user,'chinese food, I am allergic to soy');
      assert.match(r.reply,/alternative/i);
      assert.ok(r.trace.some(t=>t.name==='search_menu'&&t.status==='success'&&object(t.arguments).cuisine==='chinese'),r.debug);
      assert.ok(!r.trace.some(t=>t.name==='add_to_cart'));
    });
  }
  await check('agent asks once, preserves a named dish and keeps the total under the original budget',async()=>{
    const user=await makeUser();
    const empty=await chat(user,'make it two');
    assert.equal(empty.state,'NEEDS_CLARIFICATION');
    assert.equal(empty.reply.split('?').length,2);
    const r=await chat(user,'order pani puri regular from urban junction under 200');
    assert.equal(r.state,'PREVIEW_READY',r.debug);
    assert.equal(object((r.preview.items as unknown[])[0]).dishId,safeDishId);
    const two=await chat(user,'make it two',r.conversation);
    assert.equal(two.preview.total,184,two.debug);
    const three=await chat(user,'make it three',r.conversation);
    assert.match(three.reply,/limit/);
    assert.equal(object((await request('/api/cart',user.token)).body).subtotal,184);
    const no=await chat(user,'no',r.conversation,two.preview.confirmationId);
    assert.ok(!no.trace.some(t=>t.name==='place_order'));
    const yes=await chat(user,'yes',r.conversation);
    assert.ok(!yes.order.id);
  });
  await check('compound edits commit once, ambiguous follow-ups clarify and failed edits leave the cart intact',async()=>{
    const user=await makeUser();
    await addDish(user);
    const r=await chat(user,'make it two and add a pav bhaji regular');
    assert.equal(r.preview.total,276,r.debug);
    assert.equal(r.trace.filter(t=>t.name==='add_to_cart').length,1);
    const ambiguous=await chat(user,'make it three',r.conversation);
    assert.equal(ambiguous.state,'NEEDS_CLARIFICATION',ambiguous.debug);
    const named=await chat(user,'pani puri',r.conversation);
    assert.equal(named.preview.total,368,named.debug);
    const bad=await chat(user,'add pani puri and imaginaryfood',r.conversation);
    assert.equal(bad.state,'NO_MATCH',bad.debug);
    const cart=object((await request('/api/cart',user.token)).body);
    assert.equal(cart.subtotal,368);
    const failed=await request('/api/cart/edits',user.token,'POST',{version:cart.version,limits:{},edits:[{dish_id:safeDishId,operation:'set',quantity:9},{dish_id:peanutDishId,operation:'add',quantity:1}]},{'idempotency-key':randomUUID()});
    expectStatus(failed,409,'reject whole unsafe batch');
    const after=object((await request('/api/cart',user.token)).body);
    assert.equal(after.version,cart.version);assert.equal(after.subtotal,368);
    const removed=await chat(user,'remove the pav bhaji',r.conversation);
    assert.equal(removed.preview.total,276,removed.debug);
  });
  await check('lower spice swap keeps quantity and restaurant and asks before placement',async()=>{
    const user=await makeUser();await addDish(user,safeDishId,2);
    const r=await chat(user,'swap the pani puri for something less spicy');
    assert.equal(r.state,'PREVIEW_READY',r.debug);
    const row=object((r.preview.items as unknown[])[0]);
    assert.equal(row.quantity,2);
    assert.equal(row.restaurantId,'R109');
    const cart=object((await request('/api/cart',user.token)).body);
    assert.equal((cart.items as unknown[]).length,1);
    assert.ok(Number(object(object((cart.items as unknown[])[0]).dish).spiceLevel)<3);
    const yes=await chat(user,'yes',r.conversation);
    assert.ok(yes.order.id,yes.debug);
    const tracked=await chat(user,'where is my order?',r.conversation);
    assert.match(tracked.reply,/PLACED/);
    const cancelled=await chat(user,'cancel my order',r.conversation);
    assert.match(cancelled.reply,/cancelled/);
  });
  await check('temporary allergy excludes a dish even without a profile allergy',async()=>{
    const user=await makeUser({...testProfile,allergens:[]});
    const r=await chat(user,'order bhel puri from urban junction, no peanuts');
    assert.equal(r.state,'NO_MATCH',r.debug);
    assert.equal(object((await request('/api/cart',user.token)).body).subtotal,0);
  });

  await check('agent resolves an ordinal from real results and replay cannot duplicate the add',async()=>{
    const user=await makeUser();
    const list=await chat(user,'show me pani puri under 200');
    const hits=object(list.trace.find(step=>step.name==='search_menu')?.result).dishes as unknown[];
    assert.ok(hits.length>=2,list.debug);
    const body={messages:[{role:'user',content:'add the second one'}],turnId:randomUUID(),conversationId:list.conversation};
    const first=await request('/api/genie/chat',user.token,'POST',body);
    expectStatus(first,200,'ordinal selection');
    const items=object(object(first.body).pendingConfirmation).items as unknown[];
    assert.equal(object(items?.[0]).dishId,object(hits[1]).dishId,String(object(first.body).reply));
    const replay=await request('/api/genie/chat',user.token,'POST',body);
    expectStatus(replay,200,'ordinal replay');
    assert.equal(object(replay.body).resumed,true);
    const cart=object((await request('/api/cart',user.token)).body);
    assert.equal(object((cart.items as unknown[])[0]).quantity,1);
  });
  await check('agent keeps a temporary allergy across messages and rejects stale cart edits',async()=>{
    const user=await makeUser({...testProfile,allergens:[]});
    const a=await chat(user,'show me street food, no peanuts');
    const b=await chat(user,'add bhel puri from urban junction',a.conversation);
    assert.equal(b.state,'NO_MATCH',b.debug);
    const cart=object((await request('/api/cart',user.token)).body);
    await addDish(user);
    const stale=await request('/api/cart/edits',user.token,'POST',{version:cart.version,limits:{},edits:[{dish_id:safeDishId,operation:'set',quantity:2}]},{'idempotency-key':randomUUID()});
    expectStatus(stale,409,'stale cart version');
    assert.equal(object((await request('/api/cart',user.token)).body).subtotal,92);
  });
  await check('planner rejects partial plans and preserves provider failure types without live calls',async()=>{
    const original=process.env.LLM_API_KEY;
    process.env.LLM_API_KEY='offline-stub';
    try{
      let requests=0;
      const plan=await modelPlan('a complicated request','empty',[],async()=>{
        requests++;
        return Response.json({choices:[{message:{content:JSON.stringify({action:'build_cart',items:[{query:'dosa',quantity:1},{query:'rice',quantity:-1}]})}}]});
      });
      assert.equal(plan.plan,undefined);
      await assert.rejects(modelPlan('request','empty',[],async()=>{requests++;return new Response('',{status:503})}),{code:'LLM_UNAVAILABLE'});
      await assert.rejects(modelPlan('request','empty',[],async()=>{requests++;return new Response('',{status:429})}),{code:'LLM_RATE_LIMITED'});
      await assert.rejects(modelPlan('request','empty',[],async()=>{requests++;throw Object.assign(new Error('paused'),{code:'LLM_CIRCUIT_OPEN'})}),{code:'LLM_CIRCUIT_OPEN'});
      assert.equal(requests,4);
    }finally{if(original===undefined)delete process.env.LLM_API_KEY;else process.env.LLM_API_KEY=original}
  });
  await check('MCP all nine tools, strict schemas, malformed input, session isolation, expiry, replay and approval gates', async () => {
    const user = await makeUser();
    await testMcpClient(user);
    const noAuth = await fetch(`${baseUrl}/mcp`);
    assert.equal(noAuth.status, 401, 'MCP endpoint must reject missing bearer token');
  });

  const inspector=process.env.MCP_INSPECTOR_CLI;
  if(inspector)await check('external MCP Inspector executes all nine tools',async()=>{
    const user=await makeUser();
    await inspectAll(inspector,baseUrl,user.token,safeDishId);
  });

  console.log(`\nBackend regression result: ${passed} passed, ${failed} failed. No model calls were made.`);
}

try {
  await run();
} catch (error) {
  failed += 1;
  console.error(`Regression runner error: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await cleanupAllUsers();
  try { await restoreRestaurants(); }
  catch (error) { console.error(`Restaurant restore warning: ${error instanceof Error ? error.message : String(error)}`); failed += 1; }
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise<void>((resolvePromise) => server?.once('exit', () => resolvePromise()));
  }
  await prisma.close();
  if (failed > 0) process.exitCode = 1;
}
