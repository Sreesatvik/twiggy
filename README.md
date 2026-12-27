# Twiggy Genie

Twiggy Genie is a food-ordering demo for India. Users can browse a seeded catalogue, ask Genie for food, review a cart, approve sensitive orders in Twiggy, and track a simulated order. The same commerce operations are available as authenticated MCP tools.

## Current status

Implemented in this repository:

- PostgreSQL persistence through Prisma and repeatable catalogue seeding.
- Email/password sign-up and login, profile preferences, saved delivery addresses, bearer tokens, browser sessions and the required evaluation-token endpoint.
- Restaurant and dish search, estimated delivery times, single-restaurant carts, profile and cart restrictions, checkout previews, approvals, idempotent placement and order simulation.
- Nine authenticated Streamable HTTP MCP tools.
- A React web app with restaurant browsing, chat, cart editing, checkout, browser approval and order tracking.
- Offline regression/evaluation scripts and an optional configured language model planner.

Deployment to a public service has not been completed. A full live-model 25-intent evaluation has not been completed. The latest workspace edits to session restoration and order-event streaming still need a fresh verification run. Do not treat earlier passing test counts as proof for those latest edits.

## Requirements

- Node.js 20 or newer
- PostgreSQL 14 or newer
- Redis 6 or newer for shared model pacing across multiple API instances. It is optional for one local instance.
- npm

## Local setup

1. Create a PostgreSQL database named `twiggy_genie`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` for that database.
3. Install dependencies with `npm install`.
4. Emit and apply Prisma contract migrations using the project scripts described below.
5. Seed the catalogue with `npm run db:seed`.
6. Start the API in one terminal with `npm run dev:api`.
7. Start the web app in another terminal with `npm run dev:web` and open `http://localhost:5173`.
8. Create an account, save an address for the profile city, then browse or chat.

The app can use the city-center coordinates as an ETA estimate. The profile dialog can request browser geolocation to save a more precise delivery point. Browser location requires user permission.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string used by Prisma |
| `PORT` | API port. Defaults to `3000` |
| `LLM_BASE_URL` | OpenAI-compatible chat completions endpoint |
| `LLM_API_KEY` | Provider secret. Keep it in `.env` locally and in host secrets when deployed |
| `LLM_MODEL` | Provider model name |
| `REDIS_URL` | Optional Redis connection for shared model pacing |
| `LLM_MIN_INTERVAL_MS` | Minimum gap between model requests |
| `LLM_MAX_QUEUED_REQUESTS` | Maximum in-process queued model requests |
| `LLM_MAX_QUEUE_WAIT_MS` | Maximum wait for a shared Redis slot |
| `ORDER_SIMULATOR_STEP_MS` | Minimum age of the current status event before advancing an order |
| `TWIGGY_PUBLIC_URL` | Public Twiggy origin used when creating browser approval links and validating MCP origins |
| `MCP_ALLOWED_ORIGINS` | Comma-separated additional browser origins allowed to call MCP |

See `.env.example` for local values. Do not commit `.env` or paste provider keys into issues or chat.

## Database and dataset

The Prisma schema is at `backend/prisma/schema.prisma`. Migrations are under `backend/prisma/migrations/`. The generated Prisma contract files under `backend/src/prisma/` are checked in.

Typical schema workflow for a schema change:

```powershell
npm run db:contract
npm run db:plan -- --name describe_change
npm run db:migrate
npm run db:contract
npm run db:sign
```

Review the generated migration before applying it. Existing project setup may already have a signed contract. Do not create a migration for ordinary code-only changes.

The `data/` directory contains the app's JSON seed inputs: 120 restaurants, 3,000 dishes and 40 synthetic intents. `backend/src/db/seed.ts` reads from `data/`; the duplicate extracted download directory was removed. Seeding is repeatable and validates record counts, references and allergen-list shape.

**Dataset allergy assumption:** the supplied synthetic allergen lists are treated as complete. A listed allergen blocks the dish, missing or malformed facts fail closed, and only known catalogue allergen codes can be treated as verified absent. This is an explicit demo-data assumption, not verified real-world supplier information.

## Authentication and API

Protected JSON routes accept `Authorization: Bearer <token>`. Browser approval and order-event streams also require the signed-in Twiggy `HttpOnly` browser session cookie. Approval POSTs require its CSRF token.

`POST /api/eval/token` creates a fresh isolated evaluation user and returns `{ "token": "..." }`. Example:

```powershell
$body = @{ diet = 'veg'; allergens = @('peanut'); city = 'Bengaluru'; budget = 500 } | ConvertTo-Json
$result = Invoke-RestMethod -Method Post -Uri http://localhost:3000/api/eval/token -ContentType 'application/json' -Body $body
$token = $result.token
```

Do not commit or share the returned token. This route is intended for testing. It creates synthetic data and a default city-center delivery address.

Main routes:

| Route | Purpose |
| --- | --- |
| `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout` | Account and browser session |
| `POST /api/auth/restore` | Restore a browser workspace from the active browser session |
| `GET`, `PATCH /api/profile` | Read and update diet, allergens, budget and delivery city |
| `/api/addresses` | List, add, edit and archive saved delivery addresses |
| `GET /api/restaurants`, `GET /api/restaurants/:restaurantId/menu`, `GET /api/menu/search` | Search and browse the catalogue |
| `/api/cart`, `/api/cart/items`, `POST /api/cart/edits` | Read and safely change the cart |
| `POST /api/orders/preview`, `POST /api/orders` | Preview and place using a valid confirmation ID |
| `/api/approvals/:confirmationId` | Read and approve through Twiggy's browser session |
| `/api/orders/:orderId`, `/api/orders/:orderId/events`, `/api/orders/:orderId/cancel` | Track, receive status events and cancel eligible orders |
| `GET /health` | Deployment health check |

Every cart/order is scoped to its user. A cart has one restaurant. Preview binds its confirmation to cart, profile, address, price, ETA and constraints. Placement rechecks that snapshot and consumes the confirmation transactionally. High-value acknowledgement is recorded only by the authenticated Twiggy web approval route.

## MCP

The Streamable HTTP endpoint is `/mcp`. Send `Authorization: Bearer <token>` on initialization and every later request. The test token above can be used with local MCP Inspector.

```powershell
npx -y @modelcontextprotocol/inspector --cli --server-url http://localhost:3000/mcp --transport http --header "Authorization: Bearer $token" --method tools/list
```

Tools exposed:

1. `search_restaurants`
2. `search_menu`
3. `get_menu`
4. `add_to_cart`
5. `view_cart`
6. `preview_order`
7. `place_order`
8. `track_order`
9. `cancel_order`

Tool inputs are strict and outputs have typed success/error envelopes. Check `isError` before reading a tool result. `place_order` requires an unexpired confirmation from `preview_order`; MCP cannot perform trusted high-value approval. Send the provided Twiggy approval link to the customer.

Sessions are in process memory. They expire after 30 minutes idle or token expiry and are limited per user/process. A multi-instance deployment needs sticky routing or a shared session implementation. MCP Origin checks are allowlists, not browser CORS.

## Genie behavior

Genie parses deterministic requests locally and uses the configured model for language-dependent planning. A validated plan is executed by code through the shared MCP tools. Code enforces dietary/allergen policy, budget and ETA constraints, one-restaurant cart, preview and confirmation rules. The model never supplies an approval flag.

The chat route streams start, plan and tool events. Current reply text is generated from validated commerce results, then sent as short SSE text chunks before the final result event. Those chunks do not represent live model token generation. Chat turns and tool results are persisted for idempotent retries. Workspace restore is backed by browser session and conversation records, but latest changes must be reverified before relying on refresh recovery.

## Verification

These commands do not call a model:

```powershell
npm run typecheck
npm run typecheck:web
npm run test:web
npm run test:backend
npm run verify:full
npm run eval:offline
```

`test:backend` and `eval:offline` use the local PostgreSQL database and create temporary users/orders. Do not point them at production data. The backend regression temporarily changes hours/open state for seeded restaurants and restores them during cleanup.

The last recorded offline intent run before the most recent session/SSE changes was 38 of 40 passed, with one dataset mismatch and one failed expected-preview check. Both requested biryanis were unavailable in Pune in the supplied catalogue. That run made zero model requests and consumed zero model tokens. It does not measure live model quality.

The latest previously reported checks were 43 backend regressions, five frontend tests and three headless browser journeys passing before the subsequent workspace-restore and order SSE edits. The full verification command was attempted afterward but could not run because the current session could not access the installed `npm.cmd`. Re-run `npm run verify:full` in a configured local shell before submission.

The live evaluation uses the configured provider and spends tokens. Run it only when ready:

```powershell
npm run eval:run
```

It runs at least 25 of the supplied synthetic intents, checkpoints results under ignored `tmp/`, checks persisted cart state, and stops early on provider errors. Token-based costs are only estimated when `LLM_INPUT_USD_PER_MILLION` and `LLM_OUTPUT_USD_PER_MILLION` are set. No complete live 25-intent result is currently recorded.

## Deployment

The repository includes `Dockerfile` and `render.yaml`. The intended deployment is one Node service serving API, static web app and MCP on the same HTTPS origin, with external PostgreSQL. Required production values include `DATABASE_URL`, `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`, and `TWIGGY_PUBLIC_URL`; keep secret values in the host's secret manager. Apply migrations and seed the hosted database before using the service. Configure `/health` as health check, then run `npm run verify:mcp -- https://your-domain` from a machine with an appropriate test token setup.

No live deployment has been published or externally verified yet.
