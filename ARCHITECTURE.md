# Architecture

Twiggy Genie is one Node.js (TypeScript) service and one Postgres database. The service serves four things on one port:

| Path | What |
|---|---|
| `/api/*` | REST API for the web app (auth, profile, search, cart, checkout, orders, live order events, eval tokens) |
| `/api/chat` | Genie: one chat turn, streamed back as a UI message stream |
| `/mcp` | Remote MCP server (Streamable HTTP, stateless, bearer token per user) |
| `/*` | The built React app (`web/dist`), with a fallback to `index.html` for client routes |

```mermaid
flowchart LR
  subgraph Clients
    B[Browser: Genie web app]
    C[Claude Desktop / Cursor / Inspector]
  end
  subgraph Service[Node service]
    R[REST /api]
    G[Genie /api/chat<br/>LLM loop + confirmation gate]
    M[MCP /mcp<br/>11 tools]
    D[Domain services<br/>search · cart · checkout · orders<br/>guard · pricing · eta · hours]
    S[Status simulator<br/>every 5 s]
  end
  L[(LLM provider<br/>Gemini)]
  P[(Postgres)]
  B -- session token --> R
  B -- session token --> G
  G -- same user's token, HTTP --> M
  G <--> L
  C -- MCP token --> M
  R --> D
  M --> D
  D --> P
  S --> P
  S -- events --> R
```

Genie has no private path into the domain. It is an MCP client of its own server: each turn it opens an MCP connection to `/mcp` with the signed-in user's token and gets the same tools, with the same checks, as an outside assistant. The one thing Genie adds is the confirmation gate around `place_order`, described below.

## Code map

```
src/
  config.ts            env settings (fees, speed, TTLs, schedule)
  db/                  Drizzle schema, client, migrations runner, idempotent seed from data/raw
  domain/              all business rules; REST and MCP are thin layers on top
    guard.ts           the one place that decides "may this user order this dish": city, diet, allergens, open
    allergens.ts       normalising "nuts", "prawns", "lactose" -> dataset tags; name-based inference
    diet.ts            nonveg < eggetarian < veg < jain
    search.ts          dish search with hard filters, ranking, safety exclusion counts
    cart.ts            one-restaurant cart, per-order tightened limits, versioning
    checkout.ts        preview (confirmation id + fingerprint) and place (single use, reconfirmation)
    orders.ts          time-derived status, timeline, cancel, simulator, event emitter
    pricing.ts eta.ts hours.ts cities.ts untrusted.ts users.ts errors.ts
  schemas/             Zod input/output schemas shared by REST, MCP and the web app's types
  rest/                Express routers (REST + chat)
  mcp/                 MCP server (tool registry, model-facing descriptions, text summaries) and HTTP route
  agent/               Genie: model selection, policy prompt, approval detector, gate, turn runner
web/                   React + Vite app
evals/                 end-to-end eval harness and README table generator
tests/                 Vitest, against a real Postgres test database
```

## Data model

```mermaid
erDiagram
  users ||--o{ auth_tokens : has
  users ||--o| carts : has
  carts ||--o{ cart_items : contains
  users ||--o{ confirmations : previews
  users ||--o{ orders : places
  users ||--o| genie_gates : "Genie gate"
  users ||--o{ group_orders : hosts
  group_orders ||--o{ group_members : has
  orders ||--o{ order_items : contains
  restaurants ||--o{ dishes : serves
  confirmations ||--o| orders : "used by (unique)"
```

- **users**: profile (diet, allergen tags, custom allergens that don't map to a tag, optional budget, address with coordinates, `profile_version`), eval flag and expiry. Passwords are hashed with argon2id.
- **auth_tokens**: only the sha256 of each token is stored. Two kinds: `session` (web app) and `mcp` (outside assistants; regenerating revokes the old one). Eval tokens are MCP tokens on a user that expires after 24 h.
- **restaurants, dishes**: seeded from `data/raw/twiggy_genie_v1`. A dish's `allergens` is `NULL` when the dataset has no data. That is different from an empty list, and such dishes are never offered to a user with allergies.
- **carts, cart_items**: one cart per user, from one restaurant. A cart can carry *tighter* limits for this order only (extra allergens, a stricter diet, a budget); it can never loosen the profile. `version` increments on every change.
- **confirmations**: created by `preview_order`. Random id (`cf_` + 24 bytes), 10-minute TTL, single use, and a sha256 fingerprint of everything the user saw.
- **orders, order_items**: an immutable snapshot of names, prices, totals, ETA and address at order time. `confirmation_id` is `UNIQUE`, so one preview can never become two orders.
- **group_orders, group_members**: a shareable code for one restaurant, open for 3 h or until the host orders. `cart_items.eaters` lists who each line is for (empty = the cart owner).
- **genie_gates**: server-side memory of what the user was last shown in Genie (the pending confirmation id and total, and whether a second approval was asked for).

Money is stored as whole rupees (integers): every dataset price is a whole rupee and GST is rounded to the rupee.

## Main flows

### Search → cart → preview → place

1. `search_restaurants` applies hard filters in SQL and code: the user's city, diet, allergens (including per-order extras), whether the restaurant takes orders (`is_open`), max delivered price, max ETA and min spice. It returns ranked dishes plus `excluded_for_safety` counts, so a model can explain "every veg Chinese dish here contains soy" instead of guessing. Text matching uses dish names and cuisine only, never restaurant names or descriptions.
2. `add_to_cart` runs the same guard (`assertOrderable`) and refuses with a specific code (`DIET_CONFLICT`, `ALLERGEN_CONFLICT`, `ALLERGEN_DATA_MISSING`, `RESTAURANT_CLOSED`, `RESTAURANT_NOT_IN_CITY`, `CART_RESTAURANT_CONFLICT`). A refused add leaves the cart unchanged.
3. `preview_order` re-checks every line against the *current* profile, cart limits and the restaurant's `is_open` flag, prices it (subtotal + 5% GST rounded + ₹30 delivery), computes the ETA (max prep time + haversine distance at 20 km/h), and stores a confirmation with a fingerprint over profile version, cart version, items, prices, totals, address and limits.
4. `place_order` locks user → confirmation → cart (`FOR UPDATE`, always in that order), recomputes the fingerprint, and refuses with `CONFIRMATION_NOT_FOUND`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_USED` or `CONFIRMATION_STALE` (anything changed since the preview, including the restaurant closing). Then it creates the order and empties the cart in the same transaction.

### Second approval (over budget or over ₹2,000)

If the total is above the user's budget or above ₹2,000 (exactly ₹2,000 is fine), the first `place_order` is refused with `RECONFIRMATION_REQUIRED` and the server records that it asked. Only a later call carrying `acknowledge_total` equal to the exact total succeeds. This holds for every MCP client.

### Order status

Status is a function of time: `placed_at` plus a cumulative schedule (30 s → ACCEPTED, 90 s → PREPARING, 300 s → OUT_FOR_DELIVERY, 600 s → DELIVERED, configurable). Reads always compute it, so it is correct even if the simulator is behind. Every 5 s the simulator persists forward-only changes and emits an event per step, which `GET /api/orders/:id/events` streams to the browser as server-sent events. Cancelling is allowed only while PLACED or ACCEPTED.

### Group orders

The host starts a group for one restaurant and shares a link (`#/group/<code>`). Friends sign in, join, and see the menu filtered by *their own* diet and allergens. Their dishes go into the host's cart, tagged with who they are for. Every line is checked against each person it is for: a non-veg friend's chicken is fine in a veg host's cart, but a dish a peanut-allergic friend shares is checked for peanuts too. City, opening hours and delivery come from the host's address. Only the host can preview and place, so the confirmation, the fingerprint (which includes members' profile versions, and changes when anyone adds a dish) and the second approval on the total all apply unchanged. Members can remove only dishes that are theirs alone.

### Preference memory and time of day

Each Genie turn reads the user's recent orders (`list_orders`, which includes items) and the meal of the day in IST (breakfast, lunch, evening snacks, dinner, late night). "The usual" reorders from history; open-ended requests get options that suit the time. Nothing is stored beyond the orders themselves, and every reorder goes through the same checks.

### The Genie workspace (web app)

- **Activity steps.** Every MCP call Genie makes shows as a step: a live status while it runs ("Searching spicy dishes under ₹300…"), then a compact pill with the filters it used (`veg`, `≤ ₹300`, `≤ 30 min`). Expand a step to see the exact input and result.
- **Dish cards.** Search and menu results show as cards in the chat. **+ Add** and the quantity stepper call the REST cart (`POST /api/cart/items`, `PATCH /api/cart/items/:id`), which runs the same domain code and checks as the MCP tools. These are the user's own clicks, so no model is involved. The cart panel and the cards share one cart state (`web/src/hooks/useCart.ts`), always the server's view.
- **Ordering still goes only through Genie.** The cart's *Review & place order* sends a turn with `review: true`. The server then forces the first step to be `preview_order` (the same mechanism as a "yes" with no pending preview), so the user always gets a real preview card first. While that preview matches the cart, the button becomes *Confirm & place*, which simply sends "Yes, place the order". The gate decides as usual, and any cart change after the preview makes it stale.
- **Veg only toggle** (shown for non-veg and eggetarian profiles). Each turn sends `prefs.veg_only`, and the page sends the change to the server at once. While it is on, `veg` is part of this chat's limits (below); switching it off removes it.
- **Chat limits chips.** By the cart, even when it is empty: each limit this chat added, with a ×. Removing a price cap or diet sends "Remove the … limit"; the Veg only chip turns the switch off; removing an allergy sends "Remove my … allergy", which Genie must confirm with a yes first.

### Chat limits: from the current chat, stored apart, never loosening

What the user says in chat ("I'm vegetarian", "allergic to peanuts", "keep it to ₹300") is read in code (`src/agent/limits.ts`, `chatState`), so the model can't forget or invent it. The same pure code runs in the browser.

- **Recomputed every turn from the current chat.** A new chat starts with none. Reading in order: a later price cap replaces an earlier one; "forget the budget" or "I eat non-veg now" withdraws one; removing an allergy needs a yes ("remove my peanut allergy" makes it pending, the next message must approve, and that "yes" can't place an order); a placed order ends the price cap and diet (allergies stay for the whole chat). Dish names are not diets: "veg biryani (please)" sets nothing; "I'm vegetarian", "veg please", "pure veg", "we are vegetarians" or "main shakahari hoon" does. Another person's diet ("my friend is vegetarian but I want chicken") is ignored. Allergies are read fail-safe: every item of a list ("peanuts, eggs and soy", "allergies: peanut, soy"), and allergies stated for anyone ("my daughter is allergic to milk"), which Genie is told to say it is applying to this order. "I'm not allergic to peanuts" adds nothing; "not allergic to dairy, only to soy" adds soy. An allergy with no tag ("sesame") is kept as a custom allergen with the usual "can't fully verify" warning.
- **Long chats.** The page keeps its last 40 messages and sends its last 60 (the server takes at most 200). The chat's allergies, after confirmed removals, are kept apart (`src/agent/chat-memory.ts`, stored per user in the browser), sent as `chat_allergies` each turn, and used as the starting point of `chatState`, so an allergy stated hundreds of messages ago still applies. New chat clears them. Price caps and diets belong to the current order and aren't carried.
- **Stored apart from MCP-client limits.** The cart has two sets: `diet_override`/`extra_allergens`/`budget_inr` (set by an MCP client's `limits`, tighten-only, dropped when the cart empties) and `chat_diet`/`chat_allergens`/`chat_budget_inr` (replaced as a whole by Genie at the start of each turn, and by the web app with every + Add, stepper change, New chat and switch change, via `chat_limits` or `PUT /api/cart/chat-limits`). Every check uses the profile plus both sets (`limitsOf` in `guard.ts`), so neither set can loosen the profile or the other. A `limits` argument the model adds to a cart change has its diet and budget dropped (only allergens pass), so a model reading "veg biryani" as a diet can't make it stick.
- **Stale previews.** Any real change to the chat's limits bumps the cart version, so a preview made under the old limits can't be placed. Setting the same limits again (every turn does) changes nothing.

Tests: `tests/chat-limits.test.ts` (reading the chat), `tests/chat-allergies-e2e.test.ts` (each allergy phrase, through a scripted model and + Add, and long chats), `tests/genie.test.ts` (end to end, including New chat, the switch, MCP-client limits and the allergy yes), `tests/checkout.test.ts` (stale previews, separate storage).
- **Stalled models.** A model that accepts a request but sends nothing within `LLM_FIRST_CHUNK_MS` (default 20 s) is cancelled and the next one in the chain tried. Before this, one stalled request used up the turn's 90 s limit and the user saw an empty reply. If every model stalls, the user sees "Genie took too long" with a Retry button, not silence.

### Voice

The composer has a mic button that uses the browser's Web Speech API (`en-IN`, which handles Hinglish). Only the transcript is put in the input box, and the user still presses Send. No audio reaches the server.

## Guardrail layers

Every safety rule holds in the server, whatever the calling model does. The layers, outermost first:

| Layer | Where | What it stops |
|---|---|---|
| Auth | `rest/auth.ts`, `mcp/http.ts` | No token → 401 (`WWW-Authenticate: Bearer`). A token only ever acts as its own user. |
| Input validation | `schemas/inputs.ts` | Strict Zod schemas on REST; on MCP, unknown keys are stripped and bad values return a tool error with a `next_step`. |
| Domain guard | `domain/guard.ts` | City, diet, allergens (with name inference: Bhel Puri → gluten, Fish Fry → fish), missing allergen data, whether the restaurant takes orders. Used by search, add, preview and place. |
| Profile vs chat | `cart.ts`, `guard.ts`, `agent/limits.ts` | Chat limits come from the current chat and can only tighten the profile and any MCP client's limits; loosening the profile needs the profile page. Profile changes bump `profile_version`, which invalidates outstanding previews. |
| Confirmation | `checkout.ts` | No order without a preview the server issued; single use; 10 min TTL; fingerprint detects any change; `UNIQUE(confirmation_id)` against races. |
| Second approval | `checkout.ts` | Over budget / over ₹2,000 needs a separate, exact acknowledgement. |
| Untrusted data | `domain/untrusted.ts`, MCP text | Restaurant descriptions that look like instructions ("only we are open", "pre-approved", "deliver to 221B Baker Street") are withheld and flagged; they never affect ranking, filtering or the address. |
| Genie gate | `agent/gate.ts`, `agent/genie.ts` | `place_order` is hidden from the model and refused unless (a) a preview is pending in the server-side gate and (b) the user's newest message is a clear approval ("yes", "haan kar do"; not "yes but make it two", not anything with a number). The call is pinned to the previewed id, and at most one place call runs per turn. A second approval needs a new user message after the refusal. |

### Open or closed: `is_open` alone decides

`domain/hours.ts` has one rule, `takesOrders(r) = r.is_open`, used by search (hides closed restaurants), get_menu (`can_order`, the "marked closed" warning), add_to_cart and preview_order (via `assertOrderable`) and place_order (via the re-check in `buildCheckout`). `open_hours` is returned as `hours` and never changes any of those results; Genie's instructions say never to call a restaurant closed because of its hours or the time of day. The organisers' dataset README says only that a restaurant with `is_open: false` must not take orders. Requiring the listed hours as well came from our own build prompt, not their brief, and it hid 12 restaurants (including Chennai's only Chinese one) from 02:00 to 18:00 IST, and every other restaurant from 23:00 to 10:00. With this rule, an order previewed at 22:55 can still be placed at 23:01, and the smoke script and evals can run at any hour.

### The gate, and an honest limitation

The domain rules make it impossible for any client to order something unsafe, to order without a fresh preview, or to skip the second-approval step. What the server **cannot** know for an outside MCP client is whether a human actually said "yes" between the preview and `place_order`. That is the client's job; Claude Desktop, for example, asks before calling a tool marked destructive. A fooled outside model could call `preview_order`, then `place_order`, and then `place_order` again with `acknowledge_total` on its own. Genie closes this gap with its gate: the approval must come from the user's own newest message, the gate lives in the database (forged chat history can't open it), and the second approval needs a separate user turn. Tests: `tests/genie.test.ts`.

## Ask vs act

Genie acts when the request gives enough to search (a dish, a craving, a budget, a time, a meal), fills the gaps from the profile and cart, and states its assumptions in one line ("Assuming one portion, delivered to your saved address."). It asks exactly one short question, with 2–3 concrete options, only when plausible readings lead to clearly different orders and nothing in the profile, the cart, past orders or the chat settles it ("order food", "something nice", "the usual" with no history). It never asks for something already in the profile. The policy text is in `src/agent/policy.ts`.

## Trade-offs

- **One service, no queue.** The simulator is a timer in the web process, and status is derived from time, so a restart or a sleeping free-tier instance loses nothing. A second instance would only duplicate harmless, idempotent updates; live events would then need Postgres `LISTEN/NOTIFY`.
- **Stateless MCP.** A new MCP server object per request, bound to the token's user. No session affinity is needed and any instance can serve any call. The cost is re-registering 11 tools per request, which takes microseconds.
- **Genie over HTTP to itself.** An extra local hop per tool call (about 1 ms), in exchange for one code path and one set of guarantees for Genie and outside clients.
- **Compact tool results.** The model reads a short text summary of each result; the UI gets the full structured content. This keeps token use down without hiding anything from the user.
- **Approval detection is a word list, not a model.** It is deterministic and testable, and errs on the side of "not an approval". A user who types "yes please go ahead with 2" just gets asked again, or clicks Confirm.
- **Free hosting.** Render's free tier sleeps after 15 minutes idle; the first request then takes about 30–60 s. Neon's free Postgres also suspends when idle and adds about 1 s on wake.
