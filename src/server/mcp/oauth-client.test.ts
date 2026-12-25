import { afterEach, expect, it, vi } from 'vitest'
import { SIGN_IN_CALLBACK_PATH } from '../../lib/sign-in-callback'
import {
  AppDetailsNeededError,
  beginAuthorization,
  clientMetadata,
  detectSignIn,
  exchangeCode,
  PermanentOAuthError,
  refreshTokens,
} from './oauth-client'

const url = 'https://mcp.test/mcp'
const origin = 'https://bridge.test'
const issuer = 'https://accounts.test'
const registration = issuer + '/register'
const token = issuer + '/token'
const resource = 'https://mcp.test'
const metadata = {
  issuer,
  authorization_endpoint: 'https://login.test:8443/authorize',
  token_endpoint: token,
  response_types_supported: ['code'],
  scopes_supported: ['offline_access'],
  authorization_response_iss_parameter_supported: true,
}

function provider(
  options: {
    status?: number
    metadata?: object | null
    challenge?: string
    legacy?: boolean
    registrationStatus?: number
    oidc?: boolean
    secret?: string
    tokenResponse?: () => Response
  } = {},
) {
  const calls = vi.fn(async (address: URL | string, init?: RequestInit) => {
    const path = String(address)
    if (path === url) {
      return new Response('ignored', {
        status: options.status ?? 401,
        headers: {
          'WWW-Authenticate':
            options.challenge ?? 'Bearer resource_metadata="https://mcp.test/resource"',
        },
      })
    }
    if (path === resource + '/resource' && !options.legacy) {
      return Response.json({
        resource,
        authorization_servers: [issuer],
        scopes_supported: ['read'],
      })
    }
    const expectedIssuer = options.legacy ? resource : issuer
    if (options.oidc && path === expectedIssuer + '/.well-known/openid-configuration') {
      return Response.json({
        ...metadata,
        jwks_uri: issuer + '/jwks',
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
      })
    }
    if (
      !options.oidc &&
      path === expectedIssuer + '/.well-known/oauth-authorization-server' &&
      options.metadata !== null
    ) {
      return Response.json({ ...metadata, issuer: expectedIssuer, ...options.metadata })
    }
    if (path === registration) {
      return Response.json(
        {
          ...JSON.parse(String(init?.body)),
          client_id: 'registered',
          client_secret: options.secret,
        },
        { status: options.registrationStatus ?? 201 },
      )
    }
    if (path === token) {
      return (
        options.tokenResponse?.() ?? Response.json({ token_type: 'Bearer', access_token: 'access' })
      )
    }
    return new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', calls)
  return calls
}

afterEach(() => vi.unstubAllGlobals())

it('probes without credentials and distinguishes OAuth, token, open, and unknown', async () => {
  for (const [status, kind] of [
    [401, 'token'],
    [403, 'token'],
    [200, 'open'],
    [404, 'unknown'],
  ] as const) {
    provider({ status, metadata: null, legacy: true })
    expect(await detectSignIn(url, origin)).toEqual({ kind })
  }
  provider({ legacy: true, status: 200 })
  expect(await detectSignIn(url, origin)).toEqual({ kind: 'open' })
  for (const [status, legacy] of [
    [401, true],
    [200, false],
    [405, false],
  ] as const) {
    const calls = provider({ status, legacy })
    expect(await detectSignIn(url, origin)).toEqual({
      kind: 'oauth',
      setup: 'manual',
      host: 'login.test:8443',
    })
    const init = calls.mock.calls[0][1]
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).has('Authorization')).toBe(false)
    expect(JSON.parse(String(init?.body)).method).toBe('initialize')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
  }
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('Timed out', 'TimeoutError')))
  expect(await detectSignIn(url, origin)).toEqual({ kind: 'unknown' })
})

it('prefers public HTTPS client documents over registration and reuses the return link', async () => {
  provider({ metadata: { client_id_metadata_document_supported: true } })
  expect(await detectSignIn(url, origin)).toMatchObject({ setup: 'automatic' })
  for (const local of ['http://localhost:5173', 'https://localhost']) {
    expect(await detectSignIn(url, local)).toMatchObject({ setup: 'manual' })
  }
  const calls = provider({
    metadata: { client_id_metadata_document_supported: true, registration_endpoint: registration },
  })
  const { client } = await beginAuthorization(url, origin, 'state', null)
  expect(client.id).toBe(origin + '/oauth/client-metadata.json')
  expect(clientMetadata(origin)).toEqual({
    client_id: client.id,
    client_name: 'MCP Bridge',
    redirect_uris: [origin + SIGN_IN_CALLBACK_PATH],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  })
  expect(calls.mock.calls.some(([address]) => String(address) === registration)).toBe(false)
})

it('registers, requests PKCE and offline access, exchanges the code, and reuses only matching registrations', async () => {
  const calls = provider({ metadata: { registration_endpoint: registration } })
  expect(await detectSignIn(url, origin)).toMatchObject({ setup: 'automatic' })
  const result = await beginAuthorization(url, origin, 'state', null)
  const { client, server, verifier } = result
  const params = new URL(result.url).searchParams
  expect(Object.fromEntries(params)).toMatchObject({
    client_id: 'registered',
    redirect_uri: origin + SIGN_IN_CALLBACK_PATH,
    code_challenge_method: 'S256',
    scope: 'read offline_access',
    state: 'state',
    resource,
  })
  expect(params.has('code_challenge')).toBe(true)
  expect(server.issuerRequired).toBe(true)
  expect(await exchangeCode(server, client, 'code', verifier)).toMatchObject({
    access_token: 'access',
  })
  expect(String(calls.mock.calls.at(-1)?.[0])).toBe(token)
  const body = new URLSearchParams(String(calls.mock.calls.at(-1)?.[1]?.body))
  expect(Object.fromEntries(body)).toMatchObject({
    client_id: 'registered',
    code: 'code',
    code_verifier: verifier,
    resource,
  })
  await beginAuthorization(url, origin, 'again', client)
  const registrations = () =>
    calls.mock.calls.filter(([address]) => String(address) === registration)
  expect(registrations()).toHaveLength(1)
  expect(JSON.parse(String(registrations()[0][1]?.body))).toMatchObject({
    token_endpoint_auth_method: 'none',
  })
  await beginAuthorization(url, origin, 'again', { ...client, issuer: 'https://different.test' })
  await beginAuthorization(url, 'https://other.test', 'again', client)
  expect(registrations()).toHaveLength(3)
})

it('asks Google for a refresh token, and for the scope the owner chose', async () => {
  const google = 'https://accounts.google.com'
  vi.stubGlobal('fetch', async (address: URL | string) => {
    switch (String(address)) {
      case url:
        return new Response('open to look around')
      case 'https://mcp.test/.well-known/oauth-protected-resource/mcp':
        return Response.json({
          resource: url,
          authorization_servers: [google + '/'],
          scopes_supported: ['full'],
        })
      case google + '/.well-known/oauth-authorization-server':
        return Response.json({
          ...metadata,
          issuer: google,
          authorization_endpoint: google + '/o/oauth2/v2/auth',
          scopes_supported: undefined,
        })
      default:
        return new Response(null, { status: 404 })
    }
  })
  const app = { kind: 'manual', id: 'app', secret: 'private' } as const
  for (const [scope, expected] of [
    [undefined, 'full'],
    ['one two', 'one two'],
  ]) {
    const { url: login, client } = await beginAuthorization(url, origin, 'state', { ...app, scope })
    expect(Object.fromEntries(new URL(login).searchParams)).toMatchObject({
      access_type: 'offline',
      prompt: 'consent',
      scope: expected,
    })
    expect(client.scope).toBe(scope)
  }
  provider()
  const other = await beginAuthorization(url, origin, 'state', { ...app, scope: 'one' })
  const params = new URL(other.url).searchParams
  expect(params.has('access_type')).toBe(false)
  expect(params.get('scope')).toBe('one')
})

it('requests manual details when registration is unavailable or refused', async () => {
  provider()
  await expect(beginAuthorization(url, origin, 'state', null)).rejects.toThrow(AppDetailsNeededError)
  provider({ metadata: { registration_endpoint: registration }, registrationStatus: 403 })
  await expect(beginAuthorization(url, origin, 'state', null)).rejects.toThrow(AppDetailsNeededError)
})

it('retains the issuer requirement from OIDC discovery', async () => {
  provider({ oidc: true })
  const { server } = await beginAuthorization(url, origin, 'state', { kind: 'manual', id: 'app' })
  expect(server.issuerRequired).toBe(true)
})

it('registers a confidential client when public clients are unsupported', async () => {
  const calls = provider({
    metadata: {
      registration_endpoint: registration,
      token_endpoint_auth_methods_supported: ['client_secret_basic'],
    },
    secret: 'private',
  })
  const { server, client } = await beginAuthorization(url, origin, 'state', null)
  expect(client.method).toBe('client_secret_basic')
  const tokens = await refreshTokens(server, client, 'keep')
  expect(tokens.refresh_token).toBe('keep')
  expect(new Headers(calls.mock.calls.at(-1)?.[1]?.headers).get('Authorization')).toBe(
    'Basic ' + btoa('registered:private'),
  )
})

it('binds manual credentials to one issuer and sends the secret only at the token endpoint', async () => {
  const calls = provider({
    challenge: 'Bearer resource_metadata="https://mcp.test/resource", scope="write"',
    metadata: {
      client_id_metadata_document_supported: true,
      token_endpoint_auth_methods_supported: ['client_secret_post'],
    },
  })
  const {
    server,
    client,
    verifier,
    url: login,
  } = await beginAuthorization(url, origin, 'state', {
    kind: 'manual',
    id: 'owner',
    secret: 'private',
  })
  expect(client.issuer).toBe(issuer)
  expect(new URL(login).searchParams.get('scope')).toBe('write offline_access')
  expect(login).not.toContain('private')
  await exchangeCode(server, client, 'code', verifier)
  const body = new URLSearchParams(String(calls.mock.calls.at(-1)?.[1]?.body))
  expect(body.get('client_secret')).toBe('private')
  const other = { ...client, issuer: 'https://other.test' }
  await expect(beginAuthorization(url, origin, 'state', other)).rejects.toThrow(AppDetailsNeededError)
  const publicClient = { ...other, secret: undefined }
  expect((await beginAuthorization(url, origin, 'state', publicClient)).client.issuer).toBe(issuer)
  await expect(exchangeCode(server, other, 'code', verifier)).rejects.toThrow()
  expect(calls.mock.calls.filter(([address]) => String(address) === token)).toHaveLength(1)
})

it('rejects unsafe endpoints, mismatched issuers and oversized metadata', async () => {
  for (const fields of [
    { authorization_endpoint: 'http://insecure.test/auth' },
    { token_endpoint: 'https://user:hidden@accounts.test/token' },
    { registration_endpoint: 'http://insecure.test/register' },
    { issuer: 'https://different.test' },
    { padding: 'x'.repeat(256 * 1024) },
  ]) {
    provider({ metadata: fields })
    expect(await detectSignIn(url, origin)).toEqual({ kind: 'unknown' })
  }
  const calls = provider({ challenge: 'Bearer resource_metadata="http://insecure.test"' })
  expect(await detectSignIn(url, origin)).toEqual({ kind: 'unknown' })
  expect(calls).toHaveBeenCalledTimes(1)
})

it.each([
  'invalid_grant',
  'invalid_client',
  'unauthorized_client',
  'bad_refresh_token',
  'incorrect_client_credentials',
])('requests JSON and rejects HTTP 200 %s before parsing tokens', async (error) => {
  const calls = provider({
    tokenResponse: () => Response.json({ error, access_token: 'ignore', token_type: 'Bearer' }),
  })
  const { server, client, verifier } = await beginAuthorization(url, origin, 'state', {
    kind: 'manual',
    id: 'app',
  })
  await expect(exchangeCode(server, client, 'code', verifier)).rejects.toThrow(PermanentOAuthError)
  await expect(refreshTokens(server, client, 'refresh')).rejects.toThrow(PermanentOAuthError)
  const requests = calls.mock.calls.filter(([address]) => String(address) === token)
  expect(requests).toHaveLength(2)
  for (const [, init] of requests) {
    expect(new Headers(init?.headers).get('Accept')).toBe('application/json')
  }
})

it('distinguishes permanent OAuth errors from transient HTTP failures with the same body', async () => {
  for (const status of [400, 429, 500]) {
    provider({ tokenResponse: () => Response.json({ error: 'invalid_grant' }, { status }) })
    const { server, client } = await beginAuthorization(url, origin, 'state', {
      kind: 'manual',
      id: 'app',
    })
    const renewal = refreshTokens(server, client, 'refresh')
    if (status === 400) {
      await expect(renewal).rejects.toThrow(PermanentOAuthError)
    } else {
      await expect(renewal).rejects.toThrow('OAuth renewal failed')
    }
  }
})
