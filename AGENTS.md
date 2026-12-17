# AGENTS.md — MCP OAuth Bridge

## What this is

Many MCP clients (ChatGPT, Claude, etc.) only connect to remote MCP servers over **OAuth**. Most MCP providers only accept a **bearer token / API key**. This app sits in between:

```
MCP client ──OAuth──▶ Bridge (this app) ──Bearer token──▶ Upstream MCP servers
```

The owner signs in once, adds upstream servers in the web UI, and every MCP client authenticates against the owner's account.

## Tech stack

| Layer | Choice |
| --- | --- |
| Framework | TanStack Start (React, file-based routes, server functions) |
| Data fetching | TanStack Query, wired to the router with `@tanstack/react-router-ssr-query` |
| Runtime | Cloudflare Workers via `@cloudflare/vite-plugin` |
| Database | Cloudflare D1 (binding `DB`), Drizzle ORM + SQL migrations in `migrations/` |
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
bun run build
bun run typecheck                                 # tsc --noEmit
bun run lint
bun run test
bun run cf-typegen                                # wrangler types → worker-configuration.d.ts
bun run db:generate                               # drizzle-kit generate → migrations/
bunx wrangler d1 migrations apply DB --local      # apply migrations locally
bun run deploy                                    # migrate remote D1, then wrangler deploy
```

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
| Upstream token encryption key (AES-GCM) | `upstream-tokens` |

Need another key later? Add a label — never a new secret.

- **Source:** Workers secret `APP_SECRET` only. Never generate it, never store it or anything derived from it in D1. Local dev reads it from `.dev.vars` (gitignored).
- **Missing or too short (< 32 chars):** every page shows one friendly screen ("Finish setup: add your app secret in Cloudflare") with short steps. `/mcp` routes return a plain 503. Don't crash.
- **Changing `APP_SECRET`:** the owner is signed out, and saved upstream tokens can no longer be read. Those servers show "Re-enter token" in the UI; nothing is deleted.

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
- Transport to clients: Streamable HTTP. Transport to upstreams: Streamable HTTP, with SSE fallback; send `Authorization: Bearer <token>` (plus any custom headers the owner set).
- **Merging (2+ upstreams on `/mcp`):** combine tools, prompts, resources, and resource templates into one server.
  - Tools and prompts: `{slug}__{name}`.
  - Resources: rewrite URIs to a bridge-owned form that encodes the slug, and map back on read.
  - Route each call to the right upstream by its prefix; strip the prefix before forwarding.
  - If one upstream fails, keep serving the others and log the failure.
  - MCP Apps: rewrite `ui://` links in tool `_meta` like resource URIs. A tool called by its unprefixed name is accepted when exactly one selected upstream has it (apps call their own tools that way).
- **Pass-through, both modes:** merge upstream capabilities (incl. `listChanged`, `subscribe`, `logging`) and `capabilities.extensions`; forward `instructions` (merged: one section per slug). Extensions the client declares at `initialize` are saved on its connection and declared to upstreams on every later request.
- **Events:** requests are stateless. `tools/call` answers as a stream so progress and log messages arrive while it runs; a dropped stream cancels the upstream call. `GET` opens the event stream (list changes, subscribed resource updates, logs). Subscriptions are saved on the connection and applied by that stream. Sampling, elicitation and roots are not supported (they need sessions).
- Slugs: lowercase `a-z0-9-`, unique, not reserved (`api`, `auth`, `oauth`, `settings`, ...). Changing a slug warns that connected clients must reconnect.

### Upstream management (web UI)
- Add / edit / remove / enable / disable an upstream: name, slug, URL, token, optional headers.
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
- Tests for merge/prefix routing, slug validation, the single-owner guard, key derivation, and the missing-secret screen.
