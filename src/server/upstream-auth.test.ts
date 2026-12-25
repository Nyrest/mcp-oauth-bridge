import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { SIGN_IN_CALLBACK_PATH } from '../lib/sign-in-callback'
import { getDb } from './db'
import { ensureMigrated } from './db/migrate'
import { upstream, upstreamOAuth } from './db/schema'
import { connectionDetails, upstreamView } from './mcp/credentials'
import { checkConnection } from './mcp/upstream-client'
import { clientSchema } from './mcp/oauth-client'
import { mockUpstreamAuth } from './mock-upstream-auth'
import { getAccessToken, getSignIn, openRecord } from './upstream-access'
import { signInCallback } from './upstream-callback'

const bindings = vi.hoisted(() => ({ APP_SECRET: 'test-only-secret'.repeat(3), session: 'owner' }))
vi.mock('cloudflare:workers', () => ({
  env: bindings,
  DurableObject: class {
    constructor(
      readonly ctx: DurableObjectState,
      readonly env: Env,
    ) {}
  },
}))
vi.mock('./auth', () => ({
  getAuth: async () => ({
    api: {
      getSession: async () => (bindings.session ? { session: { id: bindings.session } } : null),
    },
  }),
}))

const origin = 'https://bridge.test'
const issuer = 'https://issuer.test'
const id = 'upstream'
const details = { name: 'Docs', slug: 'docs', url: 'https://docs.test/mcp' }
const manual = { id: 'manual', secret: 'private-client-secret' }
const initial = {
  access_token: 'original-access',
  refresh_token: 'original-refresh',
  token_type: 'Bearer',
  expires_in: 3600,
}
let now: number
let namespace: ReturnType<typeof mockUpstreamAuth>
const object = () => namespace.get(id)
const tokenRequest = vi.fn<(body: URLSearchParams) => Response | Promise<Response>>()
const authRow = () =>
  getDb().select().from(upstreamOAuth).where(eq(upstreamOAuth.upstreamId, id)).get()
const alarm = () => namespace.alarms.get(id)
async function fire() {
  const time = alarm()
  if (!time) {
    throw new Error('No alarm')
  }
  now = time
  namespace.alarms.delete(id)
  await object().alarm()
}

beforeAll(async () => {
  const proxy = await getPlatformProxy<Env>({ persist: false, remoteBindings: false })
  Object.assign(bindings, { DB: proxy.env.DB })
  await ensureMigrated(proxy.env.DB)
  return () => proxy.dispose()
}, 15_000)

beforeEach(async () => {
  now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  bindings.session = 'owner'
  bindings.APP_SECRET = 'test-only-secret'.repeat(3)
  namespace = mockUpstreamAuth(bindings)
  await getDb().delete(upstream)
  tokenRequest.mockReset().mockImplementation(() => Response.json(initial))
  provider(details.url, issuer)
  expect(await object().save({ ...details, authType: 'oauth', client: manual }, true)).toEqual({
    ok: true,
    data: null,
  })
})

function provider(address: string, issuer: string) {
  const resource = new URL('/resource', address).href
  vi.stubGlobal('fetch', async (url: URL | string, init?: RequestInit) => {
    switch (String(url)) {
      case address:
        return new Response(null, {
          status: 401,
          headers: { 'WWW-Authenticate': `Bearer resource_metadata="${resource}"` },
        })
      case resource:
        return Response.json({ resource: address, authorization_servers: [issuer] })
      case issuer + '/.well-known/oauth-authorization-server':
        return Response.json({
          issuer,
          authorization_endpoint: issuer + '/authorize',
          token_endpoint: issuer + '/token',
          registration_endpoint: issuer + '/register',
          response_types_supported: ['code'],
          authorization_response_iss_parameter_supported: true,
        })
      case issuer + '/register':
        return Response.json(
          { ...JSON.parse(String(init?.body)), client_id: 'dynamic' },
          { status: 201 },
        )
      case issuer + '/token':
        return tokenRequest(new URLSearchParams(String(init?.body)))
      default:
        throw new Error('Unexpected OAuth request')
    }
  })
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function start() {
  const result = await object().start(origin, 'owner')
  if (!result.ok) {
    throw new Error(result.code)
  }
  const state = new URL(result.data.url).searchParams.get('state') ?? ''
  expect(state).toMatch(/^upstream\.[\w-]{43}$/)
  return state
}

async function callback(
  state: string,
  params: Record<string, string> = { iss: issuer, code: 'ok' },
) {
  const url = new URL(SIGN_IN_CALLBACK_PATH, origin)
  url.search = new URLSearchParams({ state, ...params }).toString()
  const response = await signInCallback(new Request(url))
  expect(response.status).toBe(303)
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(response.headers.get('cache-control')).toBe('no-store')
  return response.headers.get('location')
}

async function connect() {
  expect(await callback(await start())).toBe('/?signin=done&server=upstream')
}

it('checks state, session, issuer and expiry, then consumes a valid code once', async () => {
  const state = await start()
  expect(await callback(id + '.' + 'x'.repeat(43))).toBe('/?signin=failed')
  bindings.session = ''
  expect(await callback(state)).toBe('/?signin=failed')
  bindings.session = 'someone-else'
  expect(await callback(state)).toBe('/?signin=failed')
  bindings.session = 'owner'
  expect(await callback(state, { code: 'ok' })).toBe('/?signin=failed')
  expect(await callback(await start(), { code: 'ok', iss: origin })).toBe('/?signin=failed')
  const old = await start()
  now += 600_000
  expect(await callback(old)).toBe('/?signin=failed')
  const current = await start()
  expect(await callback(current)).toBe('/?signin=done&server=upstream')
  expect(await callback(current)).toBe('/?signin=failed')
  expect(tokenRequest).toHaveBeenCalledTimes(1)
})

it('keeps working credentials on cancel or failure, masks secrets and resets stale checks', async () => {
  await getDb().update(upstream).set({ lastCheckOk: false })
  await connect()
  const [row] = await getDb().select().from(upstream)
  const view = await upstreamView(row, origin)
  expect(view).toMatchObject({
    status: 'unknown',
    hasToken: false,
    tokenUnreadable: false,
    signIn: { state: 'connected', clientId: 'manual', hasClientSecret: true },
  })
  await getDb().update(upstream).set({ lastCheckOk: false })
  const state = await start()
  expect((await getDb().select().from(upstream).get())?.lastCheckOk).toBeNull()
  const stored = JSON.stringify(await authRow())
  for (const secret of [state, manual.secret, initial.access_token, initial.refresh_token]) {
    expect(JSON.stringify(view)).not.toContain(secret)
    expect(stored).not.toContain(secret)
  }
  expect(await callback(state, { iss: issuer, error: 'access_denied' })).toBe(
    '/?signin=canceled&server=upstream',
  )
  expect(await callback(state)).toBe('/?signin=failed')
  tokenRequest.mockReturnValueOnce(new Response('sensitive response', { status: 500 }))
  expect(await callback(await start())).toBe('/?signin=failed')
  expect(await getAccessToken(id, details.url)).toBe(initial.access_token)
  // oxlint-disable-next-line no-console -- Verify the response body is absent from logs
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('sensitive response')
})

it('keeps the secret when only the scope changes, and signs out only on a real change', async () => {
  const save = (client: { id: string; secret?: string; scope?: string }) =>
    object().save({ ...details, authType: 'oauth', client }, false)
  await connect()
  await save({ id: 'manual', scope: '  ' })
  expect(await getSignIn(id)).toMatchObject({ state: 'connected', scope: null })
  await save({ id: 'manual', scope: ' read  write ' })
  expect(await getSignIn(id)).toEqual({
    state: 'signed_out',
    clientId: 'manual',
    hasClientSecret: true,
    scope: 'read write',
  })
  const result = await object().start(origin, 'owner')
  const login = new URL(result.ok ? result.data.url : '')
  expect(login.searchParams.get('scope')).toBe('read write')
  expect(await callback(login.searchParams.get('state') ?? '')).toBe(
    '/?signin=done&server=upstream',
  )
  for (const scope of [undefined, 'read write']) {
    await save({ id: 'manual', scope })
    expect(await getSignIn(id)).toMatchObject({ state: 'connected', scope: 'read write' })
  }
  await save({ id: 'manual', scope: '' })
  expect(await getSignIn(id)).toMatchObject({
    state: 'signed_out',
    hasClientSecret: true,
    scope: null,
  })
})

it('serializes rejected tokens and retains then rotates the refresh token', async () => {
  await connect()
  expect(alarm()).toBe(now + 3_000_000)
  tokenRequest.mockImplementationOnce(() =>
    Response.json({ access_token: 'second', token_type: 'Bearer', expires_in: 600 }),
  )
  const refreshed = await Promise.all(
    Array.from({ length: 8 }, () => object().renew(initial.access_token)),
  )
  expect(new Set(refreshed)).toEqual(new Set(['second']))
  expect(tokenRequest).toHaveBeenCalledTimes(2)
  expect(alarm()).toBe(now + 480_000)
  await getDb().update(upstream).set({ enabled: false })
  tokenRequest.mockImplementationOnce(() => Response.json({ ...initial, refresh_token: 'rotated' }))
  await fire()
  await fire()
  expect(tokenRequest.mock.calls.slice(1).map(([body]) => body.get('refresh_token'))).toEqual([
    'original-refresh',
    'original-refresh',
    'rotated',
  ])
})

it('keeps the queue running after a rejected job and discards a stale refresh', async () => {
  const duplicate = object().save({ ...details, slug: 'duplicate' }, true)
  const next = start()
  await expect(duplicate).rejects.toThrow()
  expect(await callback(await next)).toBe('/?signin=done&server=upstream')
  tokenRequest.mockImplementationOnce(async () => {
    await getDb().update(upstreamOAuth).set({ status: 'signed_out', tokensEnc: null })
    return Response.json({ ...initial, access_token: 'stale' })
  })
  await fire()
  expect(await authRow()).toMatchObject({ status: 'signed_out', tokensEnc: null })
  expect(alarm()).toBeUndefined()
})

it('backs off after transient errors and expires on invalid_grant', async () => {
  await connect()
  tokenRequest.mockImplementation(() => Response.json({ error: 'invalid_grant' }, { status: 503 }))
  for (const minutes of [1, 5, 15, 30, 60, 60]) {
    await fire()
    expect(alarm()).toBe(now + minutes * 60_000)
    expect((await authRow())?.status).toBe('connected')
    expect(await object().renew(initial.access_token)).toBeNull()
    expect(alarm()).toBe(now + minutes * 60_000)
  }
  tokenRequest.mockReturnValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
  await fire()
  expect(alarm()).toBeUndefined()
  expect(await authRow()).toMatchObject({ status: 'expired', tokensEnc: null })
})

it('distinguishes an outage after a 401 from permanent loss of access', async () => {
  await connect()
  const [row] = await getDb().select().from(upstream)
  tokenRequest.mockReturnValueOnce(new Response(null, { status: 503 }))
  expect(await checkConnection(connectionDetails(row))).toEqual({ ok: false, reason: 'unreachable' })
  expect((await getSignIn(id)).state).toBe('connected')
  now += 30_000
  tokenRequest.mockReturnValueOnce(Response.json({ error: 'bad_refresh_token' }))
  expect(await checkConnection(connectionDetails(row))).toEqual({ ok: false, reason: 'signed_out' })
  expect((await getSignIn(id)).state).toBe('expired')
  expect(alarm()).toBeUndefined()
})

it('allows one on-demand retry after 30 seconds even during an hour of backoff', async () => {
  await connect()
  tokenRequest.mockImplementation(() => new Response(null, { status: 503 }))
  for (let attempt = 0; attempt < 5; attempt++) {
    await fire()
  }
  expect(alarm()).toBe(now + 3_600_000)
  now += 29_999
  expect(await object().renew()).toBeNull()
  expect(tokenRequest).toHaveBeenCalledTimes(6)
  now++
  tokenRequest.mockReturnValueOnce(Response.json({ ...initial, access_token: 'recovered' }))
  expect(await Promise.all([object().renew(), object().renew()])).toEqual(['recovered', 'recovered'])
  expect(tokenRequest).toHaveBeenCalledTimes(7)
  expect((await authRow())?.retries).toBe(0)
  expect(alarm()).toBe(now + 3_000_000)
})

it('saves a late renewal after the connection stops waiting', async () => {
  await connect()
  now += 3_600_000
  const [row] = await getDb().select().from(upstream)
  let finish!: (response: Response) => void
  const started = new Promise<void>((resolve) => {
    tokenRequest.mockImplementationOnce(
      () =>
        new Promise<Response>((respond) => {
          finish = respond
          resolve()
        }),
    )
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const result = checkConnection(connectionDetails(row))
  await started
  await vi.advanceTimersByTimeAsync(15_000)
  expect(await result).toEqual({ ok: false, reason: 'timeout' })
  expect(namespace.background).toHaveLength(1)
  finish(Response.json({ ...initial, access_token: 'late' }))
  await Promise.all(namespace.background)
  expect(await getAccessToken(id, details.url)).toBe('late')
})

it('handles short lifetimes, absent refresh tokens and unknown lifetimes', async () => {
  tokenRequest.mockReturnValueOnce(Response.json({ ...initial, expires_in: 10 }))
  await connect()
  expect(alarm()).toBe(now + 30_000)
  expect(await getAccessToken(id, details.url)).toBe(initial.access_token)
  tokenRequest.mockReturnValueOnce(
    Response.json({ ...initial, refresh_token: undefined, expires_in: 180 }),
  )
  await connect()
  expect(alarm()).toBe(now + 180_000)
  await fire()
  expect((await getSignIn(id)).state).toBe('expired')
  expect(alarm()).toBeUndefined()
  tokenRequest.mockReturnValueOnce(Response.json({ ...initial, expires_in: undefined }))
  await connect()
  expect(alarm()).toBeUndefined()
  expect(await object().renew(initial.access_token)).toBe(initial.access_token)
  expect(tokenRequest).toHaveBeenCalledTimes(4)
})

it('stops on unreadable ciphertext without deleting it', async () => {
  await connect()
  const row = await authRow()
  bindings.APP_SECRET = 'changed-key'.repeat(4)
  await fire()
  expect(await authRow()).toEqual(row)
  expect(alarm()).toBeUndefined()
  expect((await getSignIn(id)).state).toBe('expired')
  expect(await object().start(origin, 'owner')).toEqual({ ok: false, code: 'sign_in_unavailable' })
})

it('requires fresh entry of a bound secret when the new address uses a different issuer', async () => {
  await connect()
  const changed = { ...details, url: 'https://new.test/mcp' }
  await object().save({ ...changed, client: { id: manual.id } }, false)
  const other = 'https://other.test'
  provider(changed.url, other)
  expect(await object().start(origin, 'owner')).toEqual({ ok: false, code: 'app_details_needed' })
  expect(tokenRequest).toHaveBeenCalledOnce()
  await object().save({ ...changed, client: manual }, false)
  expect(await callback(await start(), { iss: other, code: 'ok' })).toBe(
    '/?signin=done&server=upstream',
  )
  expect(tokenRequest).toHaveBeenCalledTimes(2)
})

it('invalidates pending sign-in and tokens on address changes, client changes and deletion', async () => {
  await connect()
  await object().save({ ...details, client: { id: manual.id } }, false)
  expect((await getSignIn(id)).state).toBe('connected')
  const state = await start()
  await object().save({ ...details, url: 'https://other.test' }, false)
  expect(await callback(state)).toBe('/?signin=failed')
  expect(alarm()).toBeUndefined()
  const row = await authRow()
  expect(row).toMatchObject({
    status: 'signed_out',
    tokensEnc: null,
    pendingEnc: null,
    server: null,
  })
  expect(await openRecord(row?.clientEnc ?? null, clientSchema)).toMatchObject({
    ...manual,
    kind: 'manual',
    issuer,
  })
  await object().save(details, false)
  await connect()
  await object().save({ ...details, client: { id: 'new' } }, false)
  expect(await getSignIn(id)).toEqual({
    state: 'signed_out',
    clientId: 'new',
    hasClientSecret: false,
    scope: null,
  })
  await object().save({ ...details, client: null }, false)
  await connect()
  expect((await getSignIn(id)).clientId).toBeNull()
  await object().save({ ...details, url: 'https://other.test' }, false)
  expect((await authRow())?.clientEnc).toBeNull()
  await object().save(details, false)
  await connect()
  const pending = await start()
  await object().clear()
  expect(await callback(pending)).toBe('/?signin=failed')
  expect(await authRow()).toBeUndefined()
  expect(alarm()).toBeUndefined()
})

it('clears OAuth state and the alarm on switching to token, and clears static credentials on switching back', async () => {
  await connect()
  await object().save({ ...details, authType: 'token', token: 'static-secret' }, false)
  expect(alarm()).toBeUndefined()
  expect(await authRow()).toBeUndefined()
  const [row] = await getDb().select().from(upstream)
  const view = await upstreamView(row, origin)
  expect(view).toMatchObject({ authType: 'token', hasToken: true, signIn: null })
  expect(JSON.stringify(view)).not.toContain('static-secret')
  await object().save({ ...details, authType: 'oauth' }, false)
  expect((await getDb().select().from(upstream).get())?.tokenEnc).toBeNull()
  expect((await getSignIn(id)).state).toBe('signed_out')
})
