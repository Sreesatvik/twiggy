# Twiggy Genie Architecture

## Purpose

Build a safe food-ordering backend, authenticated MCP server, and Genie UI. The evaluation checklist is the acceptance target. A feature is complete only when its behavior works and there is evidence for it.

Minimize model requests. Use the supplied synthetic intent data for model evaluation; do not send real customer data to an unpaid model API.

## System shape

```mermaid
flowchart LR
    Client[Genie UI or external MCP client] --> Auth[Authentication and user scope]
    Auth --> Agent[Genie one-call intent planner]
    Agent --> Orchestrator[Deterministic workflow orchestrator]
    Orchestrator --> MCP[Twiggy MCP tools]
    MCP --> Commerce[Commerce API and policy services]
    Commerce --> DB[(PostgreSQL through Prisma)]
    Simulator[Order lifecycle simulator] --> DB
    Eval[Evaluation runner] --> Agent
    Eval --> Commerce
```

Genie uses the configured language model only to understand a language-dependent turn and return a validated typed plan. Code executes search, cart, preview, confirmation, and order operations through the same MCP tools. The model does not make one new request after every tool result.

## One-turn flow

1. Authenticate the caller and load only the state needed for this turn.
2. Handle deterministic actions without Gemini when state makes them unambiguous: confirm or reject a pending preview, view cart, track or cancel an identified order, and simple quantity changes.
3. For the supplied synthetic intents, send the synthetic request needed for language understanding. Keep account identifiers, saved addresses, and profile records server-side. Do not send real customer prompts or other personal data to an unpaid API. Do not silently redact an allergy phrase from an evaluation prompt and risk changing its meaning; real-data use needs an approved privacy-safe provider or a local model.
4. Apply a project-wide model rate limiter. The configured provider returns one schema-validated plan, such as `clarify`, `search`, `build_cart`, or `edit_cart` with non-sensitive search terms and ordinary price, ETA, cuisine, or spice preferences.
5. Validate the plan and merge it with private server-side profile constraints. Never accept model-supplied safety or approval booleans.
6. Execute MCP calls sequentially. Backend ranking chooses only from results that pass policy checks.
7. Build the response and readable tool trace from actual results. If the request is ambiguous, ask one question. If there is no safe match, explain that and ask about a non-safety preference. Never relax diet or allergen rules.
8. Save a preview bound to the current user, cart, profile, address, prices, constraints, and ETA. Wait for explicit user confirmation before placement.
9. High-value approval must come through Twiggy's authenticated browser session. `place_order` uses the preview confirmation and a durable idempotency key.

An exact duplicate chat turn can be deduplicated using user, turn ID, and state version. This is request idempotency, not semantic answer caching. Do not cache live catalogue, restaurant hours, ETA, cart, order, or safety decisions.

## Component boundaries

### PostgreSQL and Prisma

PostgreSQL is the source of truth. Prisma owns schema evolution and all database access. The schema separates users, profiles, saved addresses, sessions/tokens, normalized allergen catalogue and facts, restaurants and hours, dishes, carts, confirmations, approvals, idempotency records, orders, order events, conversations, messages, and tool-call traces.

Every user-owned read and write must include the authenticated user scope. Checkout records immutable address, item, price, diet, allergen, and ETA snapshots. Database transactions protect placement and lifecycle transitions.

### Commerce API and policy services

The API owns catalog filters, ETA, restaurant-hours checks in `Asia/Kolkata`, cart rules, checkout snapshots, order lifecycle, cancellation, and per-user access. Search and checkout share policy services.

Diet, allergen, budget, restaurant-open, one-restaurant-per-cart, and confirmation rules are code-enforced at mutation and checkout boundaries. For this internship dataset only, treat every valid `allergens` list as complete: a listed allergen is `CONTAINS`; every other allergen in the dataset catalogue is `VERIFIED_ABSENT`. The seed must reject missing or malformed allergen lists rather than treating them as empty. An empty list is complete and means none of the dataset catalogue allergens are listed. This is a dataset assumption, not supplier-verified real-world allergy advice; real restaurant data needs verified facts and must fail closed when missing.

Order transitions use conditional updates inside transactions so cancellation and simulator transitions cannot both win. Repeated placement with the same preview confirmation returns the existing order.

### MCP server

Expose Streamable HTTP at `/mcp` with bearer authentication bound to one user. Keep typed input and output schemas for all nine tools:

- `search_restaurants`
- `search_menu`
- `get_menu`
- `add_to_cart`
- `view_cart`
- `preview_order`
- `place_order`
- `track_order`
- `cancel_order`

The MCP layer calls the commerce API. It cannot record high-value approval. `place_order` requires a valid, unexpired, unused preview confirmation.

The required `POST /api/eval/token` route accepts `diet`, `allergens`, `city`, and `budget`, creates a fresh isolated user, and returns `{ "token": "..." }` for use as the MCP bearer token. Because this contract supplies only a city, the backend gives the eval user a synthetic default address at that city's center. The endpoint must keep working when the profile has no explicit street address or coordinates.

### Genie agent

The planner is restricted to one configured-model request per language-dependent turn. It returns a typed intent plan, not a sequence of tool calls. A deterministic orchestrator calls MCP tools in order and records the trace. Simple stateful commands bypass the model.

The user-facing flow supports edits such as “make it two” and “swap this for something less spicy.” Persist structured conversation state and tool traces so edits do not depend on repeatedly sending the full chat history. The response always shows a cart preview before ordinary placement and waits for the user's yes.

If a rate limit or provider error occurs before the plan is accepted, leave cart/order state unchanged and return a clear temporary-unavailable response. Do not run repeated model loops. Provider limits depend on the active account and model.

## Evaluation checklist mapping

| Evaluation area | Points | Design and evidence required |
|---|---:|---|
| Auth and data model | 10 | Secure signup/login/session handling; per-user isolation; Prisma schema and migration review; tests for cross-user access rejection. |
| Commerce API | 15 | Filter and ETA cases; India-time opening hours; closed restaurant rejection; one-restaurant cart; lifecycle and cancellation-vs-simulator checks. |
| MCP server | 20 | Nine typed tools; bearer auth; confirmation enforcement; successful connection and calls from MCP Inspector or another real MCP client. |
| Agent quality | 20 | One-plan-per-turn flow; edit and clarification scenarios; cart preview before placement; no model-triggered or premature order. |
| Guardrails | 15 | Backend tests for diet/allergen traps, unknown allergen facts, budget approvals, stale previews, duplicate placement, and restaurant-description prompt injection. |
| Evals | 10 | Reproducible 25+ intent runner; task success, constraint violations, average tool calls, latency, token use, and cost; provider failures reported separately from product failures. README includes honest run results. |
| Engineering | 10 | This `ARCHITECTURE.md`, accurate README, typecheck, targeted automated tests, migration/seed instructions, and deployment instructions. |
| Bonus | +30 | Only after core scoring behavior is complete; ship a working feature, not a placeholder. |

Deterministic tests can use saved typed plans to verify backend behavior without Gemini. Report those as backend-flow tests, not as model-quality or real end-to-end LLM results. Run real model evals only deliberately, within the active quota, and record the model and settings used.

## Ask-or-act rules

- Act when the requested operation is clear, one safe result meets explicit constraints, and the relevant state is current.
- Ask one short question when a necessary choice is missing, a reference matches multiple cart items, or no item can be safely selected.
- For “make it two,” update the sole unambiguous target item. If the cart is empty or has multiple plausible targets, ask which item.
- For “swap it for something less spicy,” use the single current target if there is one, search only dishes that pass backend policy, and ask the user to choose if multiple safe candidates remain.
- Always show a preview and wait for explicit yes before placement. Extra approval above budget or ₹2,000 stays in the authenticated browser flow.
- Never ask the user to relax diet/allergen safety. If only price, ETA, spice, or cuisine blocks a safe result, ask whether they want to change that preference.

## Build order

1. Keep the schema, auth, saved-address, and ownership constraints correct.
2. Finish and verify commerce filters, ETA, hours, cart, checkout, simulator, cancellation, and idempotency.
3. Verify every MCP schema and tool through a real MCP client.
4. Verify Genie’s typed one-call planner and deterministic MCP orchestrator, including quantity edits and safe swaps.
5. Persist turn plans, tool results, and traces; make retries idempotent, then verify the deterministic backend regression suite.
6. Build and verify the required web flow: streaming chat, visible tool trace, live cart, preview/yes flow, and authenticated high-value approval.
7. Run the full local checks and manually walk through sign-up, address setup, chat streaming, cart edits, approval, placement, and tracking.
8. Deploy the web app, API, and MCP endpoint on one HTTPS origin; verify `/mcp` with a real MCP client.
9. Fix intent eval criteria, then run controlled model-quality evals when provider quota permits. Record results honestly.

## Current implementation status

Existing code includes the Prisma/PostgreSQL schema and migrations, seeded 120 restaurants and 3,000 dishes, auth/profile/address and commerce routes, nine MCP tools, preview/approval and order lifecycle paths, and an evaluation runner. `POST /api/eval/token` creates a synthetic city-center default address. Genie uses at most one typed plan from the configured model for a language-dependent turn, then orchestrates MCP calls in code; explicit cart viewing, quantity edits, track/cancel, confirmation, and the tested lower-spice swap bypass the model. Chat turns save named states, plans, tool results, and trace events in PostgreSQL. A five-minute lease blocks concurrent execution of the same turn; retries can reuse saved steps, and cart additions have stable idempotency keys. Completed turns replay from their saved result without another planner call. Eval cases checkpoint to local JSON files and resume unfinished/provider-error cases. When `REDIS_URL` is set, Redis coordinates model request pacing across API replicas; PostgreSQL remains authoritative for all commerce and turn state. Without Redis, the per-process limiter applies. Queue capacity and circuit-breaker state remain process-local. The UI now includes sign-up/login, profile and address management, streamed chat, a live cart with quantity/removal controls, visible tool steps, checkout preview, Twiggy-hosted high-value approval, and order tracking/cancellation. The Docker build packages the web app so the browser and API share one origin. Re-run typechecks, the backend regression suite, the browser walkthrough, the real MCP client check, and deployment verification after these UI and hosting changes. A completed 25-intent report after the latest agent/scorer changes is still outstanding. Do not treat target architecture as evidence that these items are finished.
