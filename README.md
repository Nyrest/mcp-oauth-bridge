# MCP Bridge

![MCP Bridge connects MCP clients to upstream servers.](docs/social-preview.png)

Connect your MCP clients to servers that use an API key, a bearer token, or sign-in. The bridge runs on Cloudflare Workers and stores encrypted server credentials in D1.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Nyrest/mcp-oauth-bridge)

Cloudflare asks for `APP_SECRET` during deployment. Use a random value of at least 32 characters, such as the output of `openssl rand -base64 32`. Keep it safe. Changing it signs you out and requires re-entering saved credentials.

## Sign in to a server

Enter the server address. If it supports sign-in, choose **Save and sign in**. Approve access on the provider’s site. The bridge renews access automatically when the provider allows it.

If the provider asks you to register an app, copy the return link shown in the bridge (for example, `https://your-bridge.example/api/servers/callback`). Paste it into the provider’s redirect URL field, then enter the client ID and any client secret in the bridge.

## Bring your servers from another app

Choose **Add server**, then open the `mcp.json` link. Paste the file from Claude, Cursor, VS Code, or a similar app and pick the servers to add. Servers that run as a program on your computer can't be added.

## See and use what a server offers

Open a server from the dashboard to see its tools, resources, and prompts. You can run a tool, open a resource, or show a prompt right there. This uses the real service, so a tool that changes things really changes them. The server's settings are on the same page.

## See what your apps did

**Activity** lists every tool call: the app, the tool, the time, how long it took, and whether it worked. In Settings you can turn this off, limit how many days, records, or megabytes to keep, or also save what was sent and returned. Those details are off by default and stored encrypted.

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
