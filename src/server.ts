import handler from '@tanstack/react-start/server-entry'
import { paraglideMiddleware } from './paraglide/server.js'
import { expireCalls } from './server/calls'
import { ensureMigrated } from './server/db/migrate'

export { UpstreamAuth } from './server/upstream-auth'

export default {
  async scheduled(_controller, env) {
    await ensureMigrated(env.DB)
    await expireCalls()
  },

  async fetch(request: Request, env: Env) {
    await ensureMigrated(env.DB)
    // Locale detection is for rendered pages. Avoid cloning streamed API request bodies.
    if (
      request.method !== 'GET' ||
      /^\/(?:api|mcp|\.well-known)(?:\/|$)/.test(new URL(request.url).pathname)
    ) {
      return handler.fetch(request)
    }
    return paraglideMiddleware(request, () => handler.fetch(request))
  },
} satisfies ExportedHandler<Env>
