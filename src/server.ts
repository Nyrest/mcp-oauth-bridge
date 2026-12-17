import handler from '@tanstack/react-start/server-entry'
import { paraglideMiddleware } from './paraglide/server.js'

export default {
  fetch(request: Request) {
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
