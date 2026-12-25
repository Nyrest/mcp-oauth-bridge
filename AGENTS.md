# AGENTS.md — MCP OAuth Bridge

## What this is

MCP clients sign in to the bridge with OAuth. The owner adds upstream servers, then enters an API key, signs in with the provider, or leaves access open when the server allows it.

```
MCP client ──OAuth──▶ Bridge (this app) ──API key, OAuth, or open access──▶ Upstream MCP servers
```

Each client authenticates against the owner's account. Upstream sign-ins are separate.

## Tech stack

| Layer | Choice |
| --- | --- |
| Framework | TanStack Start (React, file-based routes, server functions) |
| Data fetching | TanStack Query, wired to the router with `@tanstack/react-router-ssr-query` |
| Runtime | Cloudflare Workers via `@cloudflare/vite-plugin` |
| Database | Cloudflare D1 (binding `DB`), Drizzle ORM + SQL migrations in `migrations/` |
| Refresh | SQLite-backed Durable Object `UpstreamAuth` (binding `UPSTREAM_AUTH`), one per upstream |
| Auth | Better Auth — email/password, Passkey plugin, OAuth 2.1 provider plugin for MCP |
| UI | shadcn/ui + Tailwind CSS, `lucide-react` icons |
| i18n | Paraglide JS (inlang) — type-safe, tree-shaken messages |
| MCP | `@modelcontextprotocol/sdk` (server for clients, client for upstreams) |
| CLI | Wrangler (`wrangler.jsonc`) — required by the Deploy to Cloudflare button |
| Package manager | Bun (`bun.lock`; don't use npm/pnpm/yarn) |

## Commands

```sh
bun install
bun run dev                                       # local dev (Vite + workerd)
bun run check                                     # typecheck, lint and test
bun run build                                     # runs `check` first, then builds
bun run typecheck                                 # tsc --noEmit
bun run lint
bun run test
bun run cf-typegen                                # wrangler types → worker-configuration.d.ts
bun run db:generate                               # drizzle-kit generate → migrations/
bunx wrangler d1 migrations apply DB --local      # apply migrations locally
bun run deploy                                    # migrate remote D1, then wrangler deploy
```

Pushing to `main` deploys through Cloudflare Workers Builds, which doesn't wait for GitHub Actions. `prebuild` is what stops a broken deploy, so keep the checks there. `.github/workflows/checks.yml` runs the same checks on pull requests and `main`.

Run `typecheck`, `lint`, and `test` before finishing any task. Use `bun run test` (the project's test runner), not `bun test`. Bun is only the package manager and script runner; the app runs on Workers, so don't use Bun-only runtime APIs (`Bun.*`).

## Hard requirements

### One-click deploy
- **One required secret: `APP_SECRET`.** Nothing else goes in env vars; everything else is configured in the web UI.
- The Deploy button prompts for `APP_SECRET` (listed in `.dev.vars.example` with a hint such as "any long random string, e.g. `openssl rand -base64 32`").
- `wrangler.jsonc` declares the D1 binding without a fixed `database_id` so the Deploy button can provision it.
- The Worker applies any pending bundled migrations on its first request (`src/server/db/migrate.ts`, tracked in Wrangler's `d1_migrations` table), so a fresh deploy works even when the build skips migrations. The `deploy` script runs `wrangler deploy` first (which provisions D1), then applies migrations.
- Base URL is derived from the incoming request — never hardcoded.

### Secrets and encryption
**One root secret.** Everything else is derived from it with HKDF-SHA256 (Web Crypto), one `info` label per purpose:

| Derived key | `info` label |
| --- | --- |
| Better Auth secret (passed via `secret` in config) | `auth` |
| Upstream credential encryption key (AES-GCM) | `upstream-tokens` |
| Saved tool inputs and results (AES-GCM) | `call-details` |

Need another key later? Add a label — never a new secret.

- **Source:** Workers secret `APP_SECRET` only. Never generate it, never store it or anything derived from it in D1. Local dev reads it from `.dev.vars` (gitignored).
- **Missing or too short (< 32 chars):** every page shows one friendly screen ("Finish setup: add your app secret in Cloudflare") with short steps. `/mcp` routes return a plain 503. Don't crash.
- **Changing `APP_SECRET`** signs out the owner. Show "Re-enter token" for unreadable static tokens and `expired` for unreadable OAuth records. Stop renewal and keep the data.
- Encrypt upstream headers, client details, tokens and pending sign-in data (including the PKCE verifier) with `encrypt()`. Never log secrets or upstream response bodies. Views expose only owner-entered client IDs and presence flags for credentials.

### Single owner
- On first visit, if no user exists → show **Create your account** setup screen. Everything else redirects there.
- After the owner exists: setup is closed, sign-up is disabled at the server level (not just hidden in the UI). Exactly one user, ever.
- Sign in with password or **Passkey** (optional, added from Settings).

### MCP endpoints
| Route | Behavior |
| --- | --- |
| `/mcp` | Unified entry. During OAuth consent the owner picks **one or more upstreams**. The choice is stored on the grant. |
| `/mcp/{slug}` | Direct entry for one upstream. Names pass through unchanged. |

- **All entries require OAuth** (Authorization Code + PKCE, dynamic client registration, `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource` metadata). Tokens are issued for the owner's account.
- Use Streamable HTTP with clients and upstreams, with SSE fallback for upstreams. Send saved headers and the static or OAuth bearer token. OAuth overrides custom Authorization. Read usable tokens from D1, ask the object to renew within 30 seconds of expiry, and renew and replay once on HTTP 401.
- For both `/mcp` and **Test connection**, allow 15 seconds total for token lookup, renewal and connection including SSE fallback. Let the object finish renewal and save the result after a timeout. Skip unavailable servers and report `unreachable` if still connected but unable to get a token, or `signed_out` for a lost sign-in.
- **Merging (2+ upstreams selected for `/mcp`, counting ones that are off or unreachable, so names stay the same):** combine tools, prompts, resources, and resource templates into one server.
  - Tools and prompts: `{slug}__{name}`.
  - Resources: rewrite URIs to a bridge-owned form that encodes the slug, and map back on read.
  - Route each call to the right upstream by its prefix; strip the prefix before forwarding.
  - Connect only to the upstreams a request names by prefix, and to none for pings and notifications. Lists, `initialize`, event streams and unprefixed tool names need all of them.
  - If one upstream fails, keep serving the others and log the failure.
  - MCP Apps: rewrite `ui://` links in tool `_meta` like resource URIs. A tool called by its unprefixed name is accepted when exactly one selected upstream has it (apps call their own tools that way).
- **Pass-through, both modes:** merge upstream capabilities (incl. `listChanged`, `subscribe`, `logging`) and `capabilities.extensions`; forward `instructions` (merged: one section per slug). Extensions the client declares at `initialize` are saved on its connection and declared to upstreams on every later request.
- **Events:** requests are stateless. `tools/call` answers as a stream so progress and log messages arrive while it runs; a dropped stream cancels the upstream call. `GET` opens the event stream (list changes, subscribed resource updates, logs). Subscriptions are saved on the connection and applied by that stream. Sampling, elicitation and roots are not supported (they need sessions).
- Slugs: lowercase `a-z0-9-`, unique, not reserved (`api`, `auth`, `oauth`, `settings`, ...). Changing a slug warns that connected clients must reconnect.

### Upstream management (web UI)
- Add / edit / remove / enable / disable an upstream with a name, slug, URL, access method and optional headers.
- Probe without credentials and discover OAuth using the MCP SDK. Require HTTPS except HTTP on localhost. Limit each OAuth request to 10 seconds and 256 KiB.
- Prefer owner-entered client details, then the public `/oauth/client-metadata.json` document, then a matching saved registration or new dynamic registration. Bind credentials to the issuer. The owner can set the scope along with their own app details; empty means what the server suggests. Google needs `access_type=offline` and `prompt=consent` to give a refresh token. Use PKCE S256, a single-use ten-minute state, the same owner session and issuer checks at `/api/servers/callback`.
- Request JSON for code exchange and refresh. Check for OAuth errors even on HTTP 200. Treat `invalid_grant`, `invalid_client`, `unauthorized_client`, `bad_refresh_token` and `incorrect_client_credentials` as permanent unless HTTP status indicates a transient failure (408, 429 or 5xx).
- D1 owns OAuth state. Queue mutations in `UPSTREAM_AUTH.idFromName(upstream.id)`. Run migrations before RPCs and alarms. Keep only the upstream identity and alarm in the object. Refresh disabled servers too, retry transient failures with backoff, and expire revoked grants. If a token is unusable, retry on demand once 30 seconds have passed since the last failed attempt. Reset backoff on success.
- A URL or client change signs the server out. A new URL drops dynamic registration and keeps the issuer binding on manual details. If the issuer changes, return `app_details_needed` before using a saved secret. Public clients can rebind. A different client ID or any non-empty secret entry (even the same value) clears the binding. Switching methods clears the previous credentials. Never use a saved sign-in to test a different address. The same goes for saved tokens and header values: after an address change, testing or saving returns `credentials_needed` until they are typed again or removed.
- **Pages, not sidebars.** `/add` adds a server. `/servers/{slug}` manages one, with tabs for tools, resources, prompts and settings. The tab and the chosen item live in the URL. On phones the list and the item take turns.
- **Import** (`/import`, `src/lib/server-import.ts`): reads an `mcp.json` in the browser and adds the chosen servers through the same server functions as `/add`. Accepts the formats of common apps, comments, and `mcp-remote` entries. Programs that run on the owner's computer are listed but can't be added.
- **Call log** (`/activity`, `src/server/calls.ts`): one record per tool call from an app or from a server's page: app, server, tool, outcome and time. Inputs and results are saved only if the owner turns that on; they are shortened and encrypted. The owner sets limits by age, number of records and total size; the oldest go first. Size and count hold after every write using running totals, never a full scan. A daily cron applies the age limit and corrects the totals. Logging must never delay or fail a call.
- **Browse and run** (`src/server/fns/explore.ts`): list what a server offers, run a tool, open a resource, show a prompt. These always use the saved address and credentials, also for servers that are off. Forms are built from the tool's input schema (`src/lib/tool-input.ts`), with JSON as the fallback. Confirm tools marked destructive. Never retry a tool call. Show results as text, images, audio or downloads; never render HTML from a server.
- Files in `src/server/fns/` export only server functions. Any other export pulls server code into the browser bundle and breaks the build.
- **Test connection** button shows whether it works and what it offers (tool count etc.).
- Tokens are encrypted with AES-GCM (Web Crypto, random 12-byte IV per value) using the key described in *Secrets and encryption*. They're never sent back to the browser after saving — show a masked value only.

## UI and copy guidelines

- Modern, clean, minimal. Use shadcn/ui components; don't hand-roll what shadcn provides.
- Dark / light / system theme, no flash on load.
- Responsive for phone, tablet, and desktop. Test at 375px, 768px, and 1280px.
- **Write for end users, not developers.** Plain words, short sentences.
  - Good: "Server added", "Couldn't connect — check the address and token."
  - Bad: "POST /api/upstreams 201", "D1_ERROR", "OAuth grant persisted", "Streamable HTTP transport".
- Show technical details only where the user needs them (e.g. a copyable connection URL with a short "Paste this into ChatGPT" hint).
- Every action has clear feedback (loading state, success toast, friendly error). Destructive actions ask for confirmation.
- Empty states explain the next step ("No servers yet. Add your first one.").

## Data fetching (TanStack Query)

- **Server functions are the only data API for the UI.** Use them as `queryFn` / `mutationFn`; no ad-hoc `fetch` to internal routes.
- Create one `QueryClient` per request inside the router factory (never at module level) and connect it with `setupRouterSsrQueryIntegration`.
- Define queries once with `queryOptions()` in `src/queries/`, using a key factory (e.g. `upstreamKeys.all`, `upstreamKeys.detail(slug)`).
- Route loaders prefetch with `queryClient.ensureQueryData(...)`; components read with `useSuspenseQuery` so SSR pages arrive with data.
- Every mutation invalidates the affected keys on success and shows a toast. Use optimistic updates only for instant toggles (e.g. enable/disable a server), with rollback on error.
- "Test connection" is a mutation, not a query: it runs only when the user clicks it.
- Never put upstream tokens or secrets in query results or the cache.

## Languages (i18n)

| Code | Language |
| --- | --- |
| `en` | English — **default and source language** |
| `zh-CN` | 简体中文 |
| `zh-TW` | 繁體中文 |
| `ja` | 日本語 |
| `ko` | 한국어 |
| `es` | Español |
| `fr` | Français |
| `de` | Deutsch |
| `pt-BR` | Português (Brasil) |
| `ru` | Русский |

- **No hardcoded UI text.** Every user-facing string lives in `messages/{locale}.json` and is used through Paraglide's generated functions. Add the English key first, then all other locales in the same change.
- **Missing translation → English**, never a raw key.
- **Detection:** saved choice (cookie) → browser `Accept-Language` → `en`. No locale prefix in URLs; `/mcp` paths never change.
- **Language picker** on the setup and sign-in screens and in Settings, each language shown in its own name.
- Translated pages: setup, sign-in, dashboard, settings, OAuth consent screen, error screens, toasts.
- **Not translated:** MCP tool/prompt/resource names and descriptions (they come from upstreams), logs, API error codes.
- Format dates, numbers, and relative times with `Intl` using the active locale.
- Translations follow the same plain-language rules as English: natural, short, no jargon. Not word-for-word.
- Layouts must survive longer strings (German) and CJK text: no fixed-width buttons, allow wrapping. Use logical CSS (`ms-*`, `me-*`, `text-start`) so right-to-left languages can be added later.
- A test checks every locale has exactly the same keys and placeholders as `en`.

## Workers best practices

- `compatibility_date` = date the project was created; flag `nodejs_compat`.
- Enable `observability.enabled` **and** `observability.traces.enabled`. Log structured JSON.
- Generate `Env` types with `wrangler types`; never hand-write or use `any` for bindings.
- No module-level mutable request state. Build MCP servers/clients per request.
- Use `crypto.randomUUID()` / `crypto.getRandomValues()` for IDs and secrets, never `Math.random()`.
- Compare secrets with a constant-time comparison.
- Stream upstream responses; never buffer unbounded bodies.
- Every promise is awaited, returned, or passed to `ctx.waitUntil()`.
- Validate all input (zod) at server-function and API boundaries.
- Check current Cloudflare, Better Auth, and MCP SDK docs before using an API you're unsure of; prefer installed types over memory.

## Project layout (target)

```
src/
  routes/            # TanStack Start routes (UI + API + /mcp handlers)
  components/        # app components; components/ui = shadcn
  queries/           # TanStack Query options + key factories
  server/
    auth.ts          # Better Auth config (single-owner guard, passkey, OAuth provider)
    db/              # Drizzle schema + queries
    mcp/             # bridge server, upstream client, merge/prefix logic
    crypto.ts        # APP_SECRET check, HKDF derivation, AES-GCM
messages/            # i18n: en.json (source) + one JSON per locale
migrations/          # D1 SQL migrations
wrangler.jsonc
```

## Conventions

- TypeScript strict. No `as unknown as T`.
- Small, focused changes; don't refactor unrelated code.
- Add a migration for every schema change; never edit an applied migration.
- Tests for merge/prefix routing, slug validation, the single-owner guard, key derivation, the missing-secret screen, upstream discovery and registration, callback validation, concurrent renewal, alarms, 401 replay, credential isolation, and migration of existing servers.
