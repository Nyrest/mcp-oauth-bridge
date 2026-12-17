import { createRequestHandler, defaultRenderHandler } from '@tanstack/react-router/ssr/server'
import type * as Start from '@tanstack/react-start'
import { expect, it, vi } from 'vitest'
import * as m from '@/paraglide/messages.js'
import { getRouter } from '@/router'
import { handleMcp } from '@/server/mcp/handler'

const bindings = vi.hoisted(() => ({ APP_SECRET: undefined as string | undefined }))
vi.mock('cloudflare:workers', () => ({ env: bindings }))

// Vitest has no Start RPC compiler. Run the server functions in-process so the
// real root beforeLoad, app status check and React document render together.
vi.mock('@tanstack/react-start/server', () => ({
  getRequest: () => new Request('https://bridge.example/'),
  getCookie: () => undefined,
}))
vi.mock('@tanstack/react-start', async (importOriginal) => ({
  ...(await importOriginal<typeof Start>()),
  createServerFn: () => ({
    middleware() {
      return this
    },
    validator() {
      return this
    },
    handler(fn: unknown) {
      return fn
    },
  }),
}))

it.each([
  ['missing', undefined],
  ['short', 'a'.repeat(31)],
] as const)('renders finish setup and returns plain MCP 503 for a %s secret', async (_, secret) => {
  bindings.APP_SECRET = secret
  const request = new Request('https://bridge.example/')
  const response = await createRequestHandler({ createRouter: getRouter, request })(
    defaultRenderHandler,
  )
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('text/html')
  const html = await response.text()
  expect(html).toContain(m.finish_setup_title())
  expect(html).toContain(m.finish_setup_secret())

  const mcp = await handleMcp(new Request('https://bridge.example/mcp', { method: 'POST' }))
  expect(mcp.status).toBe(503)
  expect(mcp.headers.get('content-type')).toContain('text/plain')
  expect(await mcp.text()).toBe('Service unavailable')
})

it('challenges unauthenticated requests before looking up an unknown slug', async () => {
  bindings.APP_SECRET = 'a'.repeat(32)
  // No D1 binding is provided. Looking up this slug before auth would fail.
  const request = new Request('https://bridge.example/mcp/missing', { method: 'POST' })
  const response = await handleMcp(request, 'missing')
  expect(response.status).toBe(401)
  expect(response.headers.get('WWW-Authenticate')).toBe(
    'Bearer resource_metadata="https://bridge.example/.well-known/oauth-protected-resource/mcp/missing"',
  )
})
