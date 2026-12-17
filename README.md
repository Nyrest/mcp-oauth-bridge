# MCP Bridge

![MCP Bridge: OAuth in, API key out. Connect OAuth-only MCP clients to servers that take an API key.](docs/social-preview.png)

Connect OAuth-based MCP clients to servers that use API keys or bearer tokens. The bridge runs on Cloudflare Workers and stores encrypted server credentials in D1.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Nyrest/mcp-oauth-bridge)

Cloudflare asks for `APP_SECRET` during deployment. Use a random value of at least 32 characters, such as the output of `openssl rand -base64 32`. Keep it safe. Changing it signs you out and requires re-entering saved credentials.

## Local development

Install Bun and a current Node.js LTS release. Copy `.dev.vars.example` to `.dev.vars` and set a separate local `APP_SECRET`.

```sh
bun install
bun run dev
```

The database tables are created automatically on the first request, both locally and after deploying.

Open the local URL printed by Vite. Installation generates Worker types and locale modules even without a local secret. Run `bun run prepare` to regenerate them manually.

### Test first use of the production build

With the local secret configured, use the same fresh directory in both Wrangler commands. Choose a new directory name each time to start with an empty local database.

```sh
bun run build
bunx wrangler dev --config dist/server/wrangler.json --local --persist-to .wrangler/preview-1
```

Open the printed URL and create a test account. The Servers page should open at `/` and stay signed in after a reload.
