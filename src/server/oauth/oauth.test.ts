import { applyMigrations, bundledMigrations } from '../db/migrate'
import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { handleAuth } from '../auth'
import { getDb } from '../db'
import { callLog, upstream } from '../db/schema'
import { registerOwner } from '../fns/setup'
import { handleMcp } from '../mcp/handler'
import { verifyMcpRequest } from '../mcp-auth'
import { connectedApps, disconnect, updateAppItems, updateSelection } from './connections'
import { consentDetails, decideConsent } from './consent'
import { parseTarget } from './resources'

const bindings = vi.hoisted(() => ({
  env: { APP_SECRET: 'test-only-secret'.repeat(3) },
  pending: [] as Promise<unknown>[],
}))
vi.mock('cloudflare:workers', () => ({
  env: bindings.env,
  waitUntil: (promise: Promise<unknown>) => bindings.pending.push(promise),
}))

const origin = 'https://bridge.example'
const resource = origin + '/mcp'
const unified = { kind: 'unified' } as const
const direct = { kind: 'single', slug: 'docs' } as const

const parse = (...values: string[]) =>
  parseTarget(origin, new URLSearchParams(values.map((v) => ['resource', v])))

it('matches a single exact resource, defaulting to the unified endpoint', () => {
  expect(parse()).toEqual(unified)
  expect(parse(resource)).toEqual(unified)
  expect(parse(resource + '/docs')).toEqual(direct)
  expect(parse(resource + '/docs/extra')).toBeNull()
  expect(parse(resource + '/docs#fragment')).toBeNull()
  expect(parse(resource, resource + '/docs')).toBeNull()
  expect(parse('https://other.example/mcp')).toBeNull()
})

it('challenges anonymous /mcp/unknown with path-specific discovery', async () => {
  const result = await handleMcp(new Request(resource + '/unknown', { method: 'POST' }), 'unknown')

  expect(result.status).toBe(401)
  expect(result.headers.get('WWW-Authenticate')).toBe(
    `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/unknown"`,
  )
})

function authRequest(path: string, options?: RequestInit) {
  return handleAuth({ request: new Request(origin + '/api/auth/' + path, options) })
}

const verifier = 'a'.repeat(64)
const redirect = 'https://claude.ai/api/mcp/auth_callback'
const owner = { name: 'Owner', email: 'owner@example.org', password: 'test password' }

function post(body: object) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', origin },
    body: JSON.stringify(body),
  }
}

async function exchange(body: Record<string, string>) {
  return authRequest('oauth2/token', { method: 'POST', body: new URLSearchParams(body) })
}

async function setupClient() {
  const proxy = await getPlatformProxy<Env>({ persist: false, remoteBindings: false })
  onTestFinished(async () => {
    await Promise.all(bindings.pending.splice(0))
    await proxy.dispose()
  })
  const { DB } = proxy.env
  Object.assign(bindings.env, { DB })
  await applyMigrations(DB, bundledMigrations)
  const setup = new Request(origin + '/setup', post(owner))
  expect(await registerOwner(setup, owner)).toEqual({ ok: true, data: null })
  expect(await registerOwner(setup, owner)).toEqual({ ok: false, code: 'owner_exists' })
  expect((await authRequest('sign-up/email', post(owner))).status).toBe(404)
  expect(await getDb().query.session.findMany()).toHaveLength(1)
  const signIn = await authRequest('sign-in/email', post(owner))
  const cookie = signIn.headers.get('set-cookie')?.split(';')[0] ?? ''
  expect(cookie).toContain('session_token')
  const request = new Request(origin + '/oauth/consent', { headers: { cookie, origin } })
  const db = getDb()
  await db.insert(upstream).values(
    ['docs', 'code', 'off'].map((id) => ({
      id,
      slug: id,
      name: id,
      url: 'https://example.org',
      enabled: id !== 'off',
    })),
  )
  const registration = await authRequest(
    'oauth2/register',
    post({
      client_name: 'Claude',
      redirect_uris: [redirect],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  )
  expect(registration.status).toBe(201)
  const { client_id: clientId } = await registration.json<{ client_id: string }>()
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: 'code',
    state: 'opaque',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    scope: 'mcp offline_access',
    resource,
  })
  const authorize = async () => {
    const response = await authRequest('oauth2/authorize?' + params, {
      headers: { cookie, accept: 'text/html', 'sec-fetch-mode': 'navigate' },
    })
    const location = response.headers.get('location')
    expect(location).toMatch(/^\/oauth\/consent\?/)
    return new URL(location!, origin).search
  }
  const accept = async (query: string) => {
    const result = await decideConsent(request, {
      search: query,
      accept: true,
      upstreamIds: ['docs'],
    })
    if (!result.ok) {
      throw new Error(result.code)
    }
    const url = new URL(result.data.redirectTo)
    expect(url.searchParams.get('iss')).toBe(origin)
    expect(url.searchParams.get('state')).toBe('opaque')
    const code = url.searchParams.get('code')
    expect(code).toBeTruthy()
    const token = await exchange({
      client_id: clientId,
      redirect_uri: redirect,
      grant_type: 'authorization_code',
      code: code!,
      code_verifier: verifier,
      ...(params.has('resource') ? { resource: params.get('resource')! } : null),
    })
    if (!token.ok) {
      throw new Error(await token.text())
    }
    return token.json<{ access_token: string; refresh_token: string }>()
  }
  const check = (token: string, target: typeof unified | typeof direct = unified) =>
    verifyMcpRequest(
      new Request(resource + (target.kind === 'single' ? '/docs' : ''), {
        headers: { Authorization: 'Bearer ' + token },
      }),
      target,
    )
  return { db, request, clientId, params, authorize, accept, check }
}

async function deletedServerGrant() {
  const { db, params, authorize, accept, check, clientId } = await setupClient()
  params.set('resource', resource + '/docs')
  const { access_token: token } = await accept(await authorize())
  expect(await check(token, direct)).toEqual({ clientId, connectionId: expect.any(String), target: direct })
  await db.delete(upstream).where(eq(upstream.id, 'docs'))
  return { db, token, check }
}

it('returns JSON 404 for a valid direct grant after deletion', async () => {
  const { token, db } = await deletedServerGrant()
  const response = await handleMcp(
    new Request(resource + '/docs', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find' } }),
    }),
    'docs',
  )
  expect(response.status).toBe(404)
  expect(await response.json()).toEqual({ error: 'not_found' })
  await Promise.all(bindings.pending.splice(0))
  expect(await db.select().from(callLog)).toMatchObject([
    { tool: 'find', outcome: 'failed', upstreamId: null },
  ])
}, 30_000)

it('rejects an old direct grant after slug reuse', async () => {
  const { db, token, check } = await deletedServerGrant()
  await db.insert(upstream).values({
    id: 'replacement',
    slug: 'docs',
    name: 'Replacement',
    url: 'https://example.org',
  })
  expect(await check(token, direct)).toMatchObject({ status: 401 })
}, 30_000)

it('rejects unified and direct audience crossovers', async () => {
  const { params, authorize, accept, check } = await setupClient()
  const all = await accept(await authorize())
  expect(await check(all.access_token, direct)).toMatchObject({ status: 401 })
  params.set('resource', resource + '/docs')
  const single = await accept(await authorize())
  expect(await check(single.access_token)).toMatchObject({ status: 401 })
}, 30_000)

it('creates the only owner, grants, refreshes, updates and revokes a real D1 connection', async () => {
  const { db, request, clientId, params, authorize, accept, check } = await setupClient()
  const noPkce = new URLSearchParams(params)
  noPkce.delete('code_challenge')
  noPkce.delete('code_challenge_method')
  const refused = await authRequest('oauth2/authorize?' + noPkce, {
    headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate' },
  })
  expect(refused.headers.get('location')).toContain('error=invalid_request')
  const login = await authRequest('oauth2/authorize?' + params, {
    headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate' },
  })
  const location = new URL(login.headers.get('location') ?? '', origin)
  expect(location.pathname).toBe('/sign-in')
  const consent = new URL(location.searchParams.get('redirect') ?? '', origin)
  expect(consent.pathname).toBe('/oauth/consent')
  const search = consent.search
  expect(await consentDetails(request, search)).toMatchObject({
    ok: true,
    data: {
      appName: 'Claude',
      target: { kind: 'unified', servers: [{ id: 'docs' }, { id: 'code' }] },
    },
  })
  expect((await consentDetails(request, search + '&bad=1')).ok).toBe(false)
  const forged = new URLSearchParams(consent.searchParams.get('oauth_query') ?? '')
  forged.set('resource', resource + '/docs')
  expect((await decideConsent(request, { search: forged.toString(), accept: true })).ok).toBe(false)
  const denied = await decideConsent(request, { search, accept: false })
  expect(denied).toMatchObject({
    ok: true,
    data: { redirectTo: expect.stringContaining('error=access_denied') },
  })
  expect((await decideConsent(request, { search, accept: true, upstreamIds: ['off'] })).ok).toBe(
    false,
  )
  const tokens = await accept(search)
  expect(await check(tokens.access_token)).toEqual({
    clientId,
    connectionId: expect.any(String),
    target: { ...unified, upstreamIds: ['docs'] },
  })
  await Promise.all(bindings.pending)
  expect(await check('invalid')).toMatchObject({ status: 401 })
  const [user] = await db.query.user.findMany()
  expect(await connectedApps(origin, user.id)).toMatchObject([
    { name: 'Claude', lastUsedAt: expect.any(Number) },
  ])
  expect((await updateSelection(clientId, ['code'])).ok).toBe(true)
  const refresh = (token: string) =>
    exchange({ grant_type: 'refresh_token', client_id: clientId, refresh_token: token })
  const refreshed = await refresh(tokens.refresh_token)
  if (!refreshed.ok) {
    throw new Error(await refreshed.text())
  }
  const rotated = await refreshed.json<typeof tokens>()
  expect(await check(rotated.access_token)).toEqual({
    clientId,
    connectionId: expect.any(String),
    target: { ...unified, upstreamIds: ['code'] },
  })
  expect((await disconnect(clientId)).ok).toBe(true)
  expect(await connectedApps(origin, user.id)).toEqual([])
  expect(await check(rotated.access_token)).toMatchObject({ status: 401 })
  expect((await refresh(rotated.refresh_token)).ok).toBe(false)
  params.set('resource', resource + '/docs')
  const single = await accept(await authorize())
  expect(await check(single.access_token, direct)).toEqual({ clientId, connectionId: expect.any(String), target: direct })
  expect(await check(tokens.access_token)).toMatchObject({ status: 401 })
  expect((await disconnect(clientId)).ok).toBe(true)
  params.delete('resource')
  params.delete('scope')
  const fallback = await accept(await authorize())
  expect(await check(fallback.access_token)).toEqual({
    clientId,
    connectionId: expect.any(String),
    target: { ...unified, upstreamIds: ['docs'] },
  })
  expect(await check(tokens.access_token)).toMatchObject({ status: 401 })
}, 30_000)

it('saves disabled items at consent and updates them per app connection', async () => {
  const { request, clientId, params, authorize, accept, check, db } = await setupClient()
  params.set('resource', resource + '/docs')
  const search = await authorize()
  const result = await decideConsent(request, {
    search,
    accept: true,
    disabledItems: {
      docs: { tools: ['danger'] },
      // Ignored because 'code' is not part of this single-server grant.
      code: { tools: ['other'] },
    },
  })
  if (!result.ok) {
    throw new Error(result.code)
  }
  const url = new URL(result.data.redirectTo)
  const token = await exchange({
    client_id: clientId,
    redirect_uri: redirect,
    grant_type: 'authorization_code',
    code: url.searchParams.get('code')!,
    code_verifier: verifier,
    resource: resource + '/docs',
  })
  const { access_token } = await token.json<{ access_token: string }>()
  expect(await check(access_token, direct)).toMatchObject({
    clientId,
    target: direct,
    appDisabledItems: { docs: { tools: ['danger'] } },
  })
  const [user] = await db.query.user.findMany()
  expect(await connectedApps(origin, user.id)).toMatchObject([
    { clientId, disabledItems: { docs: { tools: ['danger'] } } },
  ])
  // Cannot configure an upstream outside this connection.
  expect(await updateAppItems(clientId, 'code', 'tools', ['x'], false)).toEqual({
    ok: false,
    code: 'invalid_input',
  })
  expect(await updateAppItems(clientId, 'docs', 'tools', ['second'], false)).toEqual({
    ok: true,
    data: { docs: { tools: ['danger', 'second'] } },
  })
  expect(await updateAppItems(clientId, 'docs', 'tools', ['danger', 'second'], true)).toEqual({
    ok: true,
    data: {},
  })
  const verified = await check(access_token, direct)
  expect(verified).not.toHaveProperty('appDisabledItems')
  // Keep accept referenced cleanly.
  expect(typeof accept).toBe('function')
}, 30_000)
