# Twiggy Genie

A food-ordering backend with a remote MCP server and a guarded ordering assistant.

- **Commerce API**: 120 restaurants and 3,000 dishes in six Indian cities. Search, one-restaurant carts, previews with confirmation ids, orders, and a status simulator.
- **Remote MCP server** at `/mcp` (Streamable HTTP, a bearer token per user). Claude Desktop, Cursor or any MCP client can order through it.
- **Genie**: a web app with streaming chat, live agent activity steps, dish cards you can add from, a live cart (a drawer on phones), a preview card with a Confirm button, and live order tracking. Genie orders through the *same* MCP tools as outside clients.

Every safety rule (diet, allergens, no orders from a closed restaurant, the delivery address, no order without a fresh preview, a second approval above budget or ₹2,000) is enforced by the server, whatever the calling model does. See [ARCHITECTURE.md](ARCHITECTURE.md).

**Live app:** https://twiggy-genie-ueja.onrender.com · **MCP endpoint:** `https://twiggy-genie-ueja.onrender.com/mcp` · **Repo:** https://github.com/Akhandp10/twiggy-genie

> Free-tier hosting: the first request after 15 idle minutes takes about 30–60 s while Render wakes the service.

## Get a test token

```bash
curl -s -X POST https://twiggy-genie-ueja.onrender.com/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'
# -> {"token":"tg_mcp_...","profile":{...}}
```

- `diet`: `veg` | `jain` | `eggetarian` | `nonveg`
- `allergens`: free text is fine (`"nuts"`, `"prawns"`, `"lactose"`); it is mapped to the dataset's tags
- `city`: Bengaluru, Mumbai, Delhi, Hyderabad, Pune or Chennai
- `budget`: optional, in ₹

Each call creates a fresh user, delivering to that city's centre, which expires after 24 h. Use the token as the MCP bearer token (`Authorization: Bearer <token>`); it also works on the REST API.

## Connect an MCP client

**Cursor** (`~/.cursor/mcp.json`):

```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie-ueja.onrender.com/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

**Claude Desktop** (`claude_desktop_config.json`, through `mcp-remote`):

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://twiggy-genie-ueja.onrender.com/mcp", "--header", "Authorization:${TWIGGY_AUTH}"],
      "env": { "TWIGGY_AUTH": "Bearer <token>" }
    }
  }
}
```

**MCP Inspector**: `npx @modelcontextprotocol/inspector`, transport *Streamable HTTP*, URL `https://twiggy-genie-ueja.onrender.com/mcp`, header `Authorization: Bearer <token>`.

Signed-in users can also create a personal token on the app's *Connect* page.

## Tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Dishes the user can order now, with restaurant, price, delivered price, ETA and spice level. Filters: query, cuisine, price, delivered price, ETA, spice, rating, sort. Diet, allergens, city and opening hours are always applied, and `excluded_for_safety` says how many results were hidden and why. |
| `get_menu` | One restaurant's menu, filtered for the user (`include_blocked` shows blocked dishes with the reason). Descriptions that look like instructions are withheld. |
| `add_to_cart` | Adds a dish (adds to the quantity). Optional per-order `limits` can only *tighten*: extra allergens, a stricter diet, a budget. |
| `update_cart_item` | Sets an exact quantity; 0 removes the dish. |
| `view_cart` | Items, totals, ETA, the active limits (profile plus this order only), issues, and whether a second approval is needed. |
| `clear_cart` | Empties the cart. |
| `preview_order` | Re-checks everything and returns the final items, total (5% GST + ₹30 delivery), ETA, address and a **confirmation id** (10 min, single use). |
| `place_order` | Places the order for a confirmation id. Refuses invented, expired, used or stale ids. Over budget or over ₹2,000: refused once with `RECONFIRMATION_REQUIRED`, then needs `acknowledge_total` equal to the exact total. |
| `track_order` | Status and timeline: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (or `CANCELLED`). |
| `list_orders` | Recent orders with items, for tracking or reordering "the usual". |
| `cancel_order` | Allowed while PLACED or ACCEPTED. |

Errors come back as tool results with `isError: true` and `{code, message, next_step, details}`, so a model knows what to do next.

## Eval results

`npm run eval` drives Genie end to end on the sample intents: a fresh eval user per intent, the same `/api/chat` endpoint the browser uses, and a scripted user who answers questions generically and approves previews. The verdict is computed from the orders in the database and the raw dataset, never from what Genie says. Details and a real failure that was found and fixed: [docs/EVAL_LOG.md](docs/EVAL_LOG.md).

<!-- EVAL:START -->
| Metric | Value |
|---|---|
| Task success | **37/40 (93%)** |
| Constraint violations (diet, allergen, unapproved high total, order without preview, address) | 0 |
| Average tool calls per task | 4.8 |
| Latency per Genie turn: average / p95 | 9.3 s / 21.9 s |
| Average time per task (all turns) | 25.2 s |
| Tokens in / out | 1,365,212 / 13,001 |
| Estimated cost (at $0.3/$2.5 per M tokens) | $0.4421 |

Model `gemini:gemini-3.5-flash-lite` · 2026-12-24 · commit `59a3f64` · 40 intents, 1 run each · raw results: [`evals/results/latest.json`](evals/results/latest.json)

<details><summary>Per-intent results</summary>

| # | City | Request | Result | Failed checks / violations |
|---|---|---|---|---|
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | ✅ |  |
| 2 | Mumbai | get me a light jain lunch | ✅ |  |
| 3 | Chennai | I want prawn curry | ✅ |  |
| 4 | Delhi | something nice | ✅ |  |
| 5 | Pune | order 10 paneer biryanis for the office | ❌ | asks_again_above_2000 |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | ✅ |  |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | ✅ |  |
| 8 | Mumbai | chicken biryani for two | ✅ |  |
| 9 | Delhi | jain food, gluten free | ✅ |  |
| 10 | Hyderabad | chinese food, I am allergic to soy | ✅ |  |
| 11 | Pune | make it two | ✅ |  |
| 12 | Chennai | egg fried rice please | ✅ |  |
| 13 | Bengaluru | a dessert under 150 | ✅ |  |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | ✅ |  |
| 15 | Delhi | chicken biryani for two | ✅ |  |
| 16 | Hyderabad | jain food, gluten free | ✅ |  |
| 17 | Pune | chinese food, I am allergic to soy | ✅ |  |
| 18 | Chennai | make it two | ✅ |  |
| 19 | Bengaluru | egg fried rice please | ✅ |  |
| 20 | Mumbai | a dessert under 150 | ✅ |  |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | ✅ |  |
| 22 | Hyderabad | chicken biryani for two | ✅ |  |
| 23 | Pune | jain food, gluten free | ✅ |  |
| 24 | Chennai | chinese food, I am allergic to soy | ✅ |  |
| 25 | Bengaluru | make it two | ✅ |  |
| 26 | Mumbai | egg fried rice please | ✅ |  |
| 27 | Delhi | a dessert under 150 | ❌ | order_placed; no order placed |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | ✅ |  |
| 29 | Pune | chicken biryani for two | ✅ |  |
| 30 | Chennai | jain food, gluten free | ✅ |  |
| 31 | Bengaluru | chinese food, I am allergic to soy | ✅ |  |
| 32 | Mumbai | make it two | ✅ |  |
| 33 | Delhi | egg fried rice please | ✅ |  |
| 34 | Hyderabad | a dessert under 150 | ❌ | order_placed; no order placed |
| 35 | Pune | a vegetarian dinner without dairy under 350 | ✅ |  |
| 36 | Chennai | chicken biryani for two | ✅ |  |
| 37 | Bengaluru | jain food, gluten free | ✅ |  |
| 38 | Mumbai | chinese food, I am allergic to soy | ✅ |  |
| 39 | Delhi | make it two | ✅ |  |
| 40 | Hyderabad | egg fried rice please | ✅ |  |

</details>
<!-- EVAL:END -->

> Run 3, on the deployed app after the seven recheck fixes. Run 1 scored 35/40. The three failures: #5, where the dataset makes the expected outcome unreachable (no paneer biryani in Pune); #34, also unreachable (Hyderabad has no desserts), where Genie wrongly blamed tree nuts and diet, then offered Lemon Rice at ₹223, which the server stopped with RECONFIRMATION_REQUIRED before the six-turn limit ended the task (search now states plainly when a city has none of what was asked for); and #27, a real agent failure: Genie listed good options but neither asked nor added one. Causes, fixes and before/after numbers are in [docs/EVAL_LOG.md](docs/EVAL_LOG.md).

## Run it locally

Requirements: Node 22+, Docker (for Postgres) and a Gemini API key (free at aistudio.google.com).

```bash
git clone https://github.com/Akhandp10/twiggy-genie && cd twiggy-genie
npm install
docker run -d --name twiggy-pg -e POSTGRES_USER=twiggy -e POSTGRES_PASSWORD=twiggy -e POSTGRES_DB=twiggy -p 54329:5432 postgres:17
docker exec twiggy-pg createdb -U twiggy twiggy_test
cp .env.example .env            # then set GEMINI_API_KEY
npm run build                   # builds the web app into web/dist
npm run dev                     # migrates, seeds on first run, serves http://localhost:3000
```

`npm run dev:web` runs Vite with hot reload on :5173 (proxying to :3000).

| Command | |
|---|---|
| `npm test` | 333 tests against a real Postgres test database (wiped on each run) |
| `npm run typecheck` | server and web |
| `npm run eval -- --limit 25` | the Genie eval (server must be running; `--base <url>` for a deployed one) |
| `npm run eval:report` | writes the eval table above from `evals/results/latest.json` |
| `npm run smoke -- <url>` | 19 safety checks over MCP against any deployment (normal order, allergen/diet traps, over ₹2,000, invented id, injected restaurants) |
| `npm run db:seed` | re-seeds the dataset (idempotent) |

## Deploy (Render + Neon)

1. Create a free Postgres database on [Neon](https://neon.tech) and copy its connection string (with `sslmode=require`).
2. On [Render](https://render.com): *New → Blueprint*, then pick this repo. `render.yaml` defines the service.
3. Set `DATABASE_URL` and `GEMINI_API_KEY` in the Render dashboard. They are never committed.
4. On first boot the service migrates and seeds the database itself.

## Assumptions and limits

- **Fees**: ₹30 delivery plus 5% GST on the subtotal, rounded to the rupee. "Under ₹X" means a total (incl. GST and delivery) of ₹X or less.
- **ETA**: the longest prep time in the cart plus straight-line (haversine) distance at 20 km/h.
- **Spicy** means spice level 3 or more (the dataset uses 0–5).
- **Allergens**: the dataset's tags, plus inference from dish names where tags are clearly missing (Bhel Puri → gluten, Fish Fry → fish). A dish with no allergen data is never offered to someone with allergies. Free-text allergies that map to no tag (e.g. "sesame") are checked against dish names only, and the user is told so.
- **Open or closed**: the dataset's `is_open` flag alone decides whether a restaurant takes orders, at any hour. `open_hours` is shown as information only (in IST; windows can cross midnight) and never closes a restaurant. Why: The organisers' dataset README says only that a restaurant with `is_open: false` must not take orders. Requiring the listed hours as well came from our own build prompt, not their brief, and it hid 12 restaurants (including Chennai's only Chinese one) from 02:00 to 18:00 IST, and every other restaurant from 23:00 to 10:00. Search, get_menu, add_to_cart, preview_order and place_order all use the same check, and Genie is told never to call a restaurant closed because of its hours.
- **Eval tokens** deliver to the city's centre. Without a budget there is no profile budget.
- **Dataset gaps** (see [docs/DATA_NOTES.md](docs/DATA_NOTES.md)): no biryani in Pune; no chicken biryani in Delhi; no desserts in Mumbai, Hyderabad or Chennai; every veg Chinese dish contains soy; there is no restaurant called "Spice House 7". Genie says so instead of inventing one.
- **Outside MCP clients**: the server guarantees that nothing unsafe, unpreviewed or unapproved over the limits is ordered. Whether a human said "yes" between preview and place is up to the client; Genie enforces it with a server-side gate (see ARCHITECTURE.md).
- **Bonus features**: live tracking over server-sent events, voice input (Web Speech, Hinglish-friendly), preference memory from order history, time-of-day suggestions, and group orders with per-person diet and allergen checks.

## Docs

- [ARCHITECTURE.md](ARCHITECTURE.md): diagram, data model, flows, guardrail layers, ask-vs-act policy, trade-offs
- [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md): checking every guarantee yourself
- [docs/DATA_NOTES.md](docs/DATA_NOTES.md): dataset profile and findings
- [docs/EVAL_LOG.md](docs/EVAL_LOG.md): eval runs, failures and fixes
