# Twiggy Genie

Twiggy Genie is a food ordering project built around PostgreSQL, a shared commerce API, authenticated MCP tools, and a Genie web app.

## Current status

The project includes PostgreSQL through Prisma, the seeded restaurant and dish catalogue, auth/profile/address and commerce APIs, the authenticated MCP server, the order simulator, and the Genie chat API. The browser has sign-up/login, streaming chat, a live cart and tool trace, saved profile/address editing, order tracking/cancellation, and the trusted high-value approval step. Redis coordination is optional locally and enabled with `REDIS_URL` for shared model request pacing across API replicas. A full 25-intent provider evaluation and deployment still need environment-specific verification.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the target architecture, evaluation checklist mapping, build order, and current gaps.

## Requirements and setup

- Node.js 20 or newer
- PostgreSQL 14 or newer
- Redis 6 or newer (optional locally; required for shared rate limiting across API replicas)
- npm

1. Create a PostgreSQL database named `twiggy_genie`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL`.
3. Install packages with `npm install`.
4. Emit the Prisma contract with `npm run db:contract`.
5. Plan and apply schema changes with `npm run db:plan -- --name <change_name>` and `npm run db:migrate`.
6. Seed the catalogue with `npm run db:seed`.
7. Set `LLM_API_KEY` for chat. The default provider is Groq's OpenAI-compatible API; set `LLM_BASE_URL` and `LLM_MODEL` to match your provider and account.
8. For shared model pacing, set `REDIS_URL` (for local Redis, `redis://localhost:6379`). Leave it empty for local single-process development.
9. Start the API with `npm run dev:api`.

In a second terminal, run `npm run dev:web` and open `http://localhost:5173`. Create an account or log in, then add a delivery address in Profile & address before checkout. The address form can use the city center for an approximate ETA or your browser location for a closer estimate.

Run `npm run typecheck` and `npm run typecheck:web` to check TypeScript.

## REST API

Authenticated routes use `Authorization: Bearer <token>`. The required test-token route creates a fresh user with `POST /api/eval/token` using a JSON profile such as:

```json
{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}
```

It returns `{ "token": "..." }`.

The eval profile supplies a city but not a street address. The API creates a synthetic default address at the city's center so checkout tests can use the token immediately.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | API health |
| `POST` | `/api/eval/token` | Create a fresh eval user and bearer token |
| `POST` | `/api/auth/signup` | Create account and profile |
| `POST` | `/api/auth/login` | Sign in |
| `POST` | `/api/auth/logout` | Revoke the browser session with CSRF protection |
| `GET`, `PATCH` | `/api/profile` | Read or update own profile |
| `GET` | `/api/restaurants` | Search by city, cuisine, rating, price, spice, ETA, diet and allergens |
| `GET` | `/api/restaurants/:restaurantId/menu` | Read a restaurant menu |
| `GET` | `/api/menu/search` | Search dishes by text, cuisine, price, rating, ETA, spice and diet filters |
| `GET`, `POST` | `/api/addresses` | List or add own saved addresses |
| `PATCH`, `DELETE` | `/api/addresses/:addressId` | Edit or archive an own saved address |
| `GET` | `/api/cart` | View own cart |
| `POST` | `/api/cart/items` | Add a dish using `{ "dishId": "D0001", "quantity": 1 }` |
| `PATCH`, `DELETE` | `/api/cart/items/:dishId` | Change quantity or remove an item |
| `POST` | `/api/orders/preview` | Validate cart and create expiring confirmation |
| `GET`, `POST` | `/api/approvals/:confirmationId` | Read or record additional approval through Twiggy's browser session and CSRF token |
| `POST` | `/api/orders` | Place order using `{ "confirmationId": "..." }` |
| `GET` | `/api/orders/:orderId` | Track own order and status events |
| `POST` | `/api/orders/:orderId/cancel` | Cancel while its status permits |
| `POST`, `GET`, `DELETE` | `/mcp` | Authenticated Streamable HTTP MCP endpoint |
| `POST` | `/api/genie/chat` | Send a chat turn to Genie and receive its tool trace |

ETA uses haversine distance, a 1.3 road-distance factor, an estimated speed of 20 km/h, and dish preparation time. Search uses the default saved address where available and otherwise falls back to a city-center coordinate. Checkout requires a default saved address. Restaurant opening hours use India time. The simulator advances eligible orders through the lifecycle every 15 seconds by default; override with `ORDER_SIMULATOR_STEP_MS`.

Order placement binds to the exact preview and uses its confirmation ID as a durable idempotency key. Repeating the same confirmed request returns the original order. Additional approval for totals above the user's budget or ₹2,000 must come from the authenticated Twiggy browser session; MCP cannot approve it.

## MCP

Phase 5 local verification passed both TypeScript checks and 44 regression checks with the external Inspector enabled. Inspector called all nine tools over Streamable HTTP, including simulated placement, tracking and cancellation. No model requests were made. Public HTTPS verification is still pending.

Keep the session ID returned at initialization and send the bearer token on every request. Close sessions with DELETE on `/mcp`. Sessions expire after 30 minutes of inactivity or at token expiry, whichever comes first. Reinitialize after a session 404. The server limits open sessions to 16 per user and 1,000 per process. Sessions are in memory, so use one instance or sticky routing. Restarting the server requires reconnection.

Requests with an Origin header must match `TWIGGY_PUBLIC_URL`, `RENDER_EXTERNAL_URL` or a trusted origin in the comma-separated `MCP_ALLOWED_ORIGINS`. Development also accepts loopback origins on the API port, 5173 and 6274. Native clients may omit Origin. This check does not replace bearer authentication or enable browser CORS.

Both searches accept `vegetarian_only`, `jain_only`, `avoid`, minimum and maximum spice, ETA, price and restaurant rating filters. Restaurant match counts include only dishes meeting the ETA limit.

Send the test token as `Authorization: Bearer <token>` to `/mcp`. MCP sessions are bound to the authenticated user and bearer token. The nine tools are `search_restaurants`, `search_menu`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.

The tools call the same commerce API and share its user scoping, diet/allergen checks, restaurant availability checks, and confirmation flow. Restaurant descriptions are untrusted data and are never instructions.

### Tool contracts and customer approval

All nine tools publish strict input objects and typed results. Read `structuredContent.result` for the typed response or parse the text block as JSON. Commerce errors set `isError` and include `code`, `error`, `status`, `message` and `retryable`. Check for errors before using results. The SDK reports malformed input through its native validation error. Never retry a mutation blindly. Reuse the same `idempotency_key` on an add retry and the same confirmation ID on a placement retry.

1. Use `search_menu` to select eligible dishes. `get_menu` returns a full menu, including potentially unsuitable items. Prices are INR per item and ETA is in minutes.
2. Call `add_to_cart` then `preview_order`. Present the items, total, address, ETA and expiration.
3. If `approvalUrl` is present, the customer opens the link and signs into the same Twiggy account. Approval over ?2,000 requires a separate checkbox. A disposable eval token has no browser login. Use a normal signup or login bearer token to test the positive approval flow.
4. Wait for the customer?s explicit yes before calling `place_order` with `confirmation_id`. Approval alone does not submit the order. Replaying a completed placement returns the existing order. A changed or expired pending preview needs a fresh review.

Set `TWIGGY_PUBLIC_URL` to the trusted HTTPS frontend origin in production. Render's `RENDER_EXTERNAL_URL` is the fallback. Local development uses `http://localhost:5173` with `npm run dev:web`. The server never builds links from request headers. Only the preview ID is in the URL. Ordinary orders return a null link.

### Repeatable MCP checks

- `npm run verify:full` starts a local test API and exercises all tools, including malformed requests and authorization failures. Use an isolated seeded development database. Fixtures temporarily change restaurant hours and clean up test users.
- To also run the external Inspector against all nine tools, install the tested CLI locally with `npm install --no-save --package-lock=false @modelcontextprotocol/inspector@2.13.0` or use an existing installation. Set `$env:MCP_INSPECTOR_CLI` to the absolute path of its `clients/launcher/build/index.js` and run `npm run verify:full`. This creates and cancels a simulated order in the test API.
- After deployment run `npm run verify:mcp -- https://your-host.example`. This creates one disposable profile, checks unauthenticated rejection, connects over Streamable HTTP, checks nine schemas and calls both searches and the cart. It does not place an order or call an LLM. Run Inspector separately for external client verification.

### Check it with MCP Inspector

With the API running locally on port 3000, create a test token in PowerShell:

```powershell
$profile = @{ diet = 'veg'; allergens = @('peanut'); city = 'Bengaluru'; budget = 500 } | ConvertTo-Json
$token = (Invoke-RestMethod -Method Post -Uri 'http://localhost:3000/api/eval/token' -ContentType 'application/json' -Body $profile).token
npx -y @modelcontextprotocol/inspector --server-url 'http://localhost:3000/mcp' --transport http --header "Authorization: Bearer $token"
```

That starts the browser Inspector. Open the URL it prints, connect, and check that all nine tools appear. Call `view_cart` first. For a one-command protocol check, use the CLI mode:

```powershell
npx -y @modelcontextprotocol/inspector --cli --server-url 'http://localhost:3000/mcp' --transport http --header "Authorization: Bearer $token" --method tools/list
```

The test token is a disposable local user token; do not paste it into a shared issue or commit it. To inspect a deployed endpoint, replace the local API URL with its HTTPS URL and create the token on that deployment.

## Genie

Genie first tries to understand the message locally. It uses recent conversation context to resolve choices like "the second one" and asks when the target is ambiguous. For a multi-item edit, it checks for a common restaurant and submits the changes together through `add_to_cart`. A cart version check rejects stale edits, an idempotency key protects retries, and a failed edit rolls back the batch.

The backend chat route uses at most one model request to return a typed plan, then Twiggy code calls the same MCP tools. Explicit cart viewing, quantity edits, order tracking/cancellation, confirmation, and the tested less-spicy swap use no model request. Configure `LLM_API_KEY`, `LLM_BASE_URL`, and `LLM_MODEL` for language-dependent chat. Genie streams its tool trace, shows a cart preview, and waits for an explicit yes before ordinary placement. High-value and over-budget orders additionally require approval through the signed-in Twiggy browser session; an MCP client cannot provide that approval. The regression suite checks API approval and placement. The Phase 6 browser checks below cover the web flow.

To manually verify the high-value UI, start the API and web app, create or log into a normal account, add enough items for a total above Rs. 2,000, and preview the cart. Confirm that the page shows the total, requires the checkbox, and does not enable approval until it is checked. Approve in Twiggy, then separately press “Confirm and place order.” A demo token has no browser session, so use sign-up or login for this check.

### Phase 6 browser verification

Local headless Chrome tested the production build with temporary accounts and a simulated order of six Mysore Masala Dosas at Rs. 2,058. At 390px and 1440px the checks covered login, a streamed cart request, collapsed tool details, changing quantities, reviewing the cart, acknowledging the high total, approving and separately confirming. Mobile cancellation and desktop delivery with all five event timestamps passed. A separate 390px check signed in at the external approval link and approved the total. The simulator was advanced directly for the delivery check.

Run `npm run test:web` for five offline checks covering stream parsing, interruption, provider errors, preview expiry and address formatting. These checks run in `npm run verify:full`. The Chrome walkthrough was a separate local run. No live model calls were made.

The existing chat API streams progress and tool results over SSE and sends the final reply in one event. The browser applies cart results immediately and reconciles with the API every 15 seconds while idle and visible. Active order tracking polls every five seconds while visible and stops at delivery or cancellation. Reloading the page ends the in-memory workspace session.

## Dataset

The dataset in `data/` contains 120 restaurants, 3,000 dishes, and 40 sample intents. Stable IDs such as `R001` and `D0001` are retained for automated checks. The seed validates record counts, restaurant references, and that every dish has an allergen-list field; it can be rerun safely.

**Dataset assumption for this internship project:** each valid dataset allergen list is complete. A listed allergen is stored as `CONTAINS`; other allergens from the dataset catalogue are `VERIFIED_ABSENT`. An empty list means none of the dataset catalogue allergens are listed. A missing or malformed list causes seeding to fail, and allergen codes outside the dataset catalogue remain unknown and blocked. This assumption makes the supplied synthetic dataset usable for allergy tests; it is not supplier-verified real-world allergy information.

The 40 sample intents are synthetic. Keep real names, addresses, account identifiers, profile data, and real customer messages out of the Gemini unpaid tier. Do not redact synthetic allergy statements in evals in a way that could make the model misunderstand them; backend allergen enforcement remains mandatory.

## Evaluations

### Phase 2 offline results

Run `npm run eval:offline` against a seeded local development database. This starts an isolated API with model access disabled. It tests local interpretation, MCP execution and database outcomes. It does not measure live model quality.

The 40-case run passed 38 (95% overall, 38/39 excluding one dataset mismatch). Average tool calls were 1.825 and average latency was 257.5 ms. There were zero model requests, zero tokens and no API spend. The runner reported one constraint violation.

Pune has no biryani in the supplied catalogue. Case 5 (paneer biryani) was classified as a dataset mismatch. Case 29 (chicken biryani) failed the expected-preview check, accounting for the reported violation. Genie left the cart unchanged and asked about alternatives. Both cases remain in the report.

### Regression and live evaluation commands

For backend safety and reliability checks without Gemini calls, with local PostgreSQL migrated and seeded, run:

```powershell
npm run verify:backend
```

This command starts a temporary local API process on an available port and runs the checks together. It covers unauthenticated access, diet and allergen blocks (including missing facts), search filters, user/cart/order isolation, replay-safe cart additions, saved chat turn/tool state, one-restaurant carts, closed restaurants and hours, over-budget and over-₹2,000 approvals, expired and stale previews, concurrent idempotent placement, a cancellation/simulator race, and a real Streamable HTTP MCP client call. It creates temporary evaluation users and orders, then removes them. It temporarily changes hours/open state for seeded restaurants `R001` and `R109` and restores them in cleanup. Run it only against your local development database, never a production database. This suite measures backend behavior; it does not measure Gemini quality or count as the 25-intent model evaluation.

With PostgreSQL seeded, the API running, and `LLM_API_KEY` configured for the API process, run:

```powershell
npm run eval:run
```

The runner uses at least 25 supplied intents. It creates an isolated eval user (including a synthetic default city-center address) for each, sends the request through Genie and MCP, then reads that user's cart back from the API to check persisted diet, allergen, and budget constraints. It removes each temporary eval user and related records after checking them. It reports task success, constraint violations, infrastructure errors, average tool calls, average latency, token usage, model requests when token usage is returned, and estimated cost. It does not approve or place orders during this single-turn run. It waits 10 seconds between intent requests by default; set `EVAL_DELAY_MS` to change the gap. The default model is `openai/gpt-oss-20b` at Groq's OpenAI-compatible API; the API spaces requests 5 seconds apart by default (`LLM_MIN_INTERVAL_MS`). It rejects requests beyond the per-process queue cap (`LLM_MAX_QUEUED_REQUESTS`), opens a per-process circuit after provider failures, and times out a stalled provider request after 30 seconds. When `REDIS_URL` is configured, a Redis Lua script also reserves shared project/model request slots across API replicas and rejects work that would wait longer than `LLM_MAX_QUEUE_WAIT_MS`. Without Redis, only the local limiter applies. On a provider rate limit or unavailable response, the eval runner stops early instead of spending calls on the remaining intents.

Each case is checkpointed to `tmp/eval-<run-key>.json` with `passed`, `failed`, `provider_error`, `execution_error`, or `dataset_mismatch` status. Rerun `npm run eval:run` with the same model, intent data, and planner/evaluator source to skip completed cases and retry only `provider_error` cases. A change to model, data, planner, or evaluator starts a new checkpoint automatically. Set `EVAL_RESUME=false` to deliberately start the same run from scratch. Checkpoint files are local, ignored by Git, and contain synthetic eval text only.

To calculate cost, set `LLM_INPUT_USD_PER_MILLION` and `LLM_OUTPUT_USD_PER_MILLION` to the configured model's input and output rates. Without both values the report marks cost as unpriced instead of guessing. `API_BASE_URL` can override the default `http://localhost:3000`; `EVAL_SAMPLE_COUNT` can select more than 25 cases, up to all 40.

Chat turns are saved in PostgreSQL `Message` rows. A turn stores its request hash, plan, named state, and completed tool results; tool-call trace rows are stored in `ToolCallEvent`. A five-minute lease prevents two API requests from executing the same turn at once. Retrying the same turn ID reuses completed tool results, while cart additions use stable idempotency keys so an interrupted retry cannot add the same dish twice. Completed turns return their saved response without another Gemini call. Evals save each finished case to an ignored local JSON checkpoint and resume unfinished/provider-error cases as described above.

```text
RECEIVED → PLANNING → PLANNED → EXECUTING → PREVIEW_READY | PLACED | COMPLETE | NO_MATCH
                                             └────────────→ NEEDS_CLARIFICATION
provider failure → PROVIDER_ERROR   |   execution failure → FAILED
```

`PROVIDER_ERROR` and `FAILED` turns can be retried with the same `turnId`. A live PostgreSQL lease rejects simultaneous retries; after five minutes a stale lease can be reclaimed. Completed tool steps are replayed from their saved results. Redis coordinates the Gemini request pace across replicas when `REDIS_URL` is set; PostgreSQL remains authoritative for turn state, cart mutations, order idempotency, approvals, and confirmations. Redis is not used to cache live menu availability, hours, ETA, prices, cart/order state, or diet/allergen decisions. Session lookups are not cached, so revocation takes effect immediately.

Genie does not retry a Gemini rate-limit response. A free-tier quota can still stop evaluation early; review the active limits in AI Studio before starting because they depend on the project and account.

**Last recorded evaluation (before saved-turn/retry changes, incomplete):** 22 of 25 intents were attempted; 20 passed, intent 5 failed, and intent 22 ended with `agent_provider_unavailable` after about 9.7 seconds. The run stopped before intent 23, so this is not a completed 25-intent score. The report showed 18 model requests, 2.273 average tool calls, 3,318.77 ms average per-intent latency, 5,491 input and 2,141 output tokens, and unpriced cost (`estimatedCostUsd: null`). Intent 5 expects a high-value confirmation for 10 paneer biryanis in Pune, but the supplied Pune catalogue has no paneer biryani, so checkout cannot reach approval; the separate backend regression covers high-value approval. No persisted cart diet, allergen, or budget violations were reported. The provider-unavailable result does not establish that Gemini returned a 429. The prior partial run got through intent 23 before a 30-second provider timeout; the earlier baseline was 15/25 by the original scorer.

Phase 2 verification with `npm run verify:full` passed both TypeScript checks and all 33 regression cases without model requests.

## Deployment

The API, web app, and remote MCP endpoint are served from one service so browser approval cookies stay same-site. The Docker build runs `npm run build:web`; the Node service serves the built UI and API together. Deploy with `PORT` supplied by the host, a reachable PostgreSQL `DATABASE_URL`, and `LLM_API_KEY`, `LLM_BASE_URL`, and `LLM_MODEL` configured as host secrets. Expose `/health` as the health check and `/mcp` over HTTPS. Never put credentials in the image or repository. Apply the Prisma contract migrations and seed the catalogue against the production database before sending users to it. Then create a test token on the deployed API and use that HTTPS URL and bearer token in MCP Inspector. Hosting account, database credentials, and a public service URL are still required to publish and externally verify a deployment.

## Project phases

1. PostgreSQL, Prisma schema/migrations, and dataset seed.
2. Shared commerce services and REST API contracts.
3. Auth/profile and the required test-token contract.
4. Cart, checkout preview, order lifecycle, and simulator.
5. Authenticated Streamable HTTP MCP server with nine tools.
6. Genie UI and authenticated browser approval experience.
7. End-to-end evaluation, documentation, and deployment.

## Important invariants

- Every cart, confirmation, and order belongs to one authenticated user.
- Diet, allergen, budget, restaurant-hours, and closed-restaurant rules are checked in backend code.
- Unknown allergen facts fail closed.
- `place_order` requires a valid, unexpired preview confirmation bound to the same user and unchanged cart.
- Genie waits for explicit user confirmation before placement; high-value approval comes from Twiggy's authenticated browser session.
- Restaurant descriptions are untrusted data, never instructions.
