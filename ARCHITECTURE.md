# Twiggy Genie architecture

## Purpose

Twiggy Genie is a demo food-ordering system with a shared commerce backend, authenticated remote MCP server and first-party chat UI. The design priorities are per-user isolation, backend-enforced food rules, explicit checkout approval and repeatable evaluation.

## Runtime shape

```mermaid
flowchart LR
  Browser[React browser app] -->|Bearer API + browser cookie| API[Express API]
  Assistant[External MCP client] -->|Streamable HTTP + bearer| MCP[MCP server]
  API --> Auth[Auth and profile services]
  API --> Agent[Genie deterministic interpreter and optional planner]
  Agent --> MCP
  MCP --> Commerce[Commerce routes and policy checks]
  Commerce --> Prisma[Prisma data access]
  Prisma --> PG[(PostgreSQL)]
  Simulator[Order simulator] --> PG
  Browser -->|SSE order events| API
  Eval[Offline and provider evaluations] --> API
```

The deployed shape is intended to be one Node service for the web app, API and MCP endpoint, so browser cookies remain same-origin. PostgreSQL is authoritative for user, cart, order, confirmation, approval, idempotency and conversation state. Redis is optional for local single-instance development and coordinates model request pacing across API instances when configured.

## Trust boundaries

1. Browser and MCP callers are untrusted. API routes authenticate and scope every record to the current user.
2. Restaurant names, menu fields and descriptions are catalogue data. They cannot alter system instructions or safety policy.
3. The language model, when enabled, returns a constrained plan. It does not call tools directly, set approvals, decide allergen safety or place orders.
4. Commerce code validates diet, allergens, open hours, city, cart composition, price, ETA and limits before mutations and again at checkout.
5. High-value approval comes from an authenticated Twiggy browser session with CSRF protection. An MCP client or a model-supplied flag cannot approve it.

## Main components

### PostgreSQL and Prisma

The Prisma data model stores users, profiles, addresses, auth tokens, browser sessions, restaurants, hours, dishes and allergen facts, carts, cart items, confirmations, approval records, orders, order items, order-status events, idempotency records, conversations, messages and tool traces.

Versions and snapshots support optimistic cart/profile/address checks. Order item and address snapshots preserve checkout facts after the catalogue or saved address changes. Foreign keys and user-scoped lookups keep ownership explicit.

Schema work uses the repository's Prisma contract and migration workflow. Review the generated migration, apply it to the intended database, regenerate/sign the contract when required, and seed catalogue data separately. Do not use production data for regression scripts.

### Authentication and browser sessions

Sign-up and login create a bearer token for API/MCP use, an HttpOnly browser session cookie and a CSRF token for browser mutations. The evaluation token endpoint creates a fresh isolated synthetic user and default city-center address.

Workspace restoration accepts the browser session cookie and CSRF proof, issues a browser-derived API bearer token that expires with that session, and returns saved conversation/order state. Logout revokes the browser session and its browser-derived token. Do not persist raw bearer tokens in local storage. Latest restore changes need a fresh local verification run.

### Commerce API

The Express API is the sole owner of commerce policy. Menu and restaurant search combine profile rules with explicit query filters and calculate ETA from preparation time plus estimated road travel. Only a single restaurant can be represented in a cart.

Cart mutations use transactions and version claims. Batched agent edits validate all resulting items and constraints before committing the batch. Request idempotency keys make retries safe. Cart restrictions only become weaker when the cart is emptied and started again, subject to the explicit profile rules.

Preview requires an active restaurant, valid default address, matching delivery city, current prices and safe dish facts. The confirmation binds cart version/content, profile version and address version to the exact total and ETA. Placement re-reads and rechecks these values inside a transaction, consumes the confirmation and writes immutable order snapshots and the initial lifecycle event.

### Order lifecycle

The simulator advances one legal transition at a time:

```text
PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
   |          |
   +----------+-> CANCELLED
```

Cancellation is accepted only from `PLACED` or `ACCEPTED`. Conditional database updates arbitrate simulator/cancellation races. Each accepted transition appends one event. The simulator is process-local; multi-instance deployments need a single elected worker or a database-backed distributed job strategy to avoid redundant polling. Conditional updates protect state integrity across instances.

### MCP server

`/mcp` uses Streamable HTTP. A bearer token is checked on initialization and every session request. Session identity is bound to the user and token hash. Sessions are in-memory, idle-expiring and capped per user/process. The server validates Origin when supplied, returns strict Zod tool schemas and checks commerce outputs before exposing them.

The nine tools are `search_restaurants`, `search_menu`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order` and `cancel_order`. All use the same commerce routes and safety rules. `place_order` accepts only a valid preview confirmation. Higher-risk approval links lead to the Twiggy browser flow.

Because MCP sessions currently live in one process, use a single API instance or sticky routing. A future horizontally scaled MCP deployment should move session state to a shared supported transport or make clients reconnect safely after instance changes.

### Genie planning and execution

Genie runs deterministic understanding first for known commands, follow-ups, cart edits, confirmations and order actions. A language-dependent message may use one request to the configured OpenAI-compatible provider. The provider response is parsed into a typed plan. Code then resolves dishes with the catalogue, executes MCP tools, checks restrictions and creates a preview. If there is not enough information or there are multiple plausible targets, Genie asks a concise clarifying question.

Execution is separate from planning. Saved turn records include a request hash, state, plan, trace and completed result. A lease prevents concurrent execution of the same turn. Tool results and idempotency keys support safe retry after interruption. Completed turns can replay from PostgreSQL without another provider request.

Provider pacing has a local queue/circuit breaker and can use Redis for cross-instance slot coordination. Redis does not cache authoritative menu availability, prices, profile rules, carts or order status. No provider request is automatically retried after a rate-limit response.

### Web app and data flow

The React app is organized by features under `frontend/src/`: `auth`, `landing`, `ordering`, `chat`, `cart`, `orders`, `profile`, `api` and `shared`.

The chat endpoint uses SSE for turn start, plan and MCP tool events. Validated response text is sent as text chunks before the final structured result. This displays progressive reply text, but it is not token streaming from the model because the model only returns a plan. The final result remains authoritative.

Cart state updates immediately from successful tool results and reconciles with the API while the page is visible. Order status uses a browser-authenticated SSE endpoint that emits committed transitions, plus a 30-second reconciliation query. SSE disconnects should be retried by the browser and terminal statuses close the stream. Verify this behavior after the latest changes.

The order preview shows items, totals, delivery ETA and destination. Extra approval requires sign-in and a CSRF-protected browser action. The browser approval page records approval only; the customer must still separately confirm placement.

## Safety invariants

- Every cart, saved address, approval, conversation, confirmation and order is user-scoped.
- An allergen conflict or unknown allergen fact blocks a dish.
- Profile diet rules apply to search, cart mutation, preview and placement.
- Closed/out-of-hours restaurants cannot accept or fulfill a new order.
- A cart has one restaurant and quantity is bounded from 1 to 20 per dish.
- Cart/profile/address changes invalidate a previous checkout snapshot.
- A preview confirmation is single-use, expires and cannot be invented by an assistant.
- High-value approval is recorded through the signed-in browser only.
- Order transitions are conditional and event history is append-only.
- User-facing assistant instructions cannot override backend policy.

## Verification map

| Risk | Evidence command or check | Limitation |
| --- | --- | --- |
| Type errors | `npm run typecheck`, `npm run typecheck:web` | Must be rerun after latest changes |
| SSE parser and expiry helpers | `npm run test:web` | Unit-level browser code checks |
| Auth, policy, carts, checkout, lifecycle and MCP SDK | `npm run test:backend` | Uses local PostgreSQL and temporary rows |
| End-to-end local checks | `npm run verify:full` | Current workspace restore/SSE changes need a fresh run |
| Intent behavior without provider spend | `npm run eval:offline` | Does not measure live model quality |
| Live language quality | `npm run eval:run` | Spends configured provider quota; latest complete run absent |
| Public MCP interop | `npm run verify:mcp -- https://<deployed-origin>` | Requires deployed HTTPS service and valid test credentials |

The last known offline 40-intent report before recent browser restoration/SSE changes was 38 passed, one dataset mismatch and one expected-preview failure. No model calls were made. The Pune catalogue contains no biryani, explaining both edge cases. Do not present this offline score as a live-model score.

The last recorded local results before those latest changes were 43 backend regressions, five frontend tests and three Chrome journeys. The current edits to browser workspace restoration and order-event SSE were not included in a completed verification run. Deployment and remote MCP verification are also pending.

## Deployment shape

`Dockerfile` builds the Vite frontend and runs the Node API. `render.yaml` describes a Render web service and external environment values. The host needs PostgreSQL connectivity, provider credentials and the same HTTPS origin for browser approval. Configure `/health`, apply schema migrations, seed the hosted database, and run an external MCP client check. Deployment is not complete until these steps succeed against the public service.
