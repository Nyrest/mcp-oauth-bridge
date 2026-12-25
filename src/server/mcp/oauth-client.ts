import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  refreshAuthorization,
  registerClient,
  selectResourceURL,
  startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { OAuthMetadataSchema } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { OAuthMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { SIGN_IN_CALLBACK_PATH } from '../../lib/sign-in-callback'
import type { SignInSupport } from '../types'
import { validAddress } from './address'
import { implementation } from './upstream-client'

export type { OAuthTokens }
export const clientSchema = z.object({
  kind: z.enum(['manual', 'dynamic', 'cimd']),
  id: z.string(),
  secret: z.string().optional(),
  issuer: z.string().optional(),
  redirectUri: z.string().optional(),
  method: z.string().optional(),
  // Set only when the owner chose what access to ask for.
  scope: z.string().optional(),
})
export const serverSchema = z.object({
  issuer: z.string(),
  issuerRequired: z.boolean(),
  metadata: OAuthMetadataSchema,
  resource: z.string().optional(),
  scope: z.string().optional(),
})
export type OAuthClient = z.infer<typeof clientSchema>
export type OAuthServer = z.infer<typeof serverSchema>

export class AppDetailsNeededError extends Error {}
export class PermanentOAuthError extends Error {}

function checkAddress(address: string) {
  if (!validAddress(address)) {
    throw new Error('Invalid OAuth address')
  }
}

async function request(url: string | URL, init?: RequestInit) {
  checkAddress(String(url))
  return fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(10_000) })
}

// The SDK reads whole bodies, including error responses. Limit chunked bodies too.
async function oauthFetch(url: string | URL, init?: RequestInit) {
  const response = await request(url, init)
  if (!response.body) {
    return response
  }
  const reader = response.body.getReader()
  const bytes = new Uint8Array(256 * 1024)
  let size = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) {
      return new Response(bytes.subarray(0, size), {
        status: response.status,
        headers: response.headers,
      })
    }
    const value: unknown = chunk.value
    if (!ArrayBuffer.isView(value) || size + value.byteLength > bytes.length) {
      await reader.cancel()
      throw new Error('OAuth response limit exceeded')
    }
    bytes.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength), size)
    size += value.byteLength
  }
}

// selectResourceURL needs a provider without a validateResourceURL override.
// Sign-in storage and redirects are handled separately by the Durable Object.
const discoveryProvider: OAuthClientProvider = {
  redirectUrl: undefined,
  clientMetadata: { redirect_uris: [] },
  clientInformation: () => undefined,
  tokens: () => undefined,
  saveTokens: () => {},
  redirectToAuthorization: () => {},
  saveCodeVerifier: () => {},
  codeVerifier: () => '',
}

// The SDK constructs discovery URLs from the issuer's origin, losing userinfo,
// and its OIDC parser strips the RFC 9207 flag. Check both on the wire.
const discoveryHints = z.object({
  authorization_servers: z.array(z.string()).optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
})

async function discover(url: string) {
  const probe = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: implementation,
      },
    }),
  })
  const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(probe)
  await probe.body?.cancel()
  let issuerRequired = false
  let failed = false
  const {
    authorizationServerUrl,
    authorizationServerMetadata: metadata,
    resourceMetadata,
  } = await discoverOAuthServerInfo(url, {
    resourceMetadataUrl,
    async fetchFn(endpoint, init) {
      // Discovery falls back on *any* resource error. Don't downgrade network
      // failures or rejected URLs to a successful legacy discovery.
      if (failed) {
        throw new Error('OAuth discovery failed')
      }
      try {
        const response = await oauthFetch(endpoint, init)
        if (response.ok) {
          const body = await response
            .clone()
            .json()
            .catch(() => null)
          const hints = discoveryHints.safeParse(body).data
          const issuer = hints?.authorization_servers?.[0]
          if (issuer) {
            checkAddress(issuer)
          }
          issuerRequired = hints?.authorization_response_iss_parameter_supported === true
        }
        return response
      } catch {
        failed = true
        throw new Error('OAuth discovery failed')
      }
    },
  })
  if (!metadata || (probe.ok && !resourceMetadata)) {
    const fallback: SignInSupport = probe.ok
      ? { kind: 'open' }
      : [401, 403].includes(probe.status)
        ? { kind: 'token' }
        : { kind: 'unknown' }
    return { fallback }
  }
  const { issuer, authorization_endpoint, token_endpoint, registration_endpoint } = metadata
  checkAddress(authorizationServerUrl)
  checkAddress(issuer)
  checkAddress(authorization_endpoint)
  checkAddress(token_endpoint)
  if (registration_endpoint) {
    checkAddress(registration_endpoint)
  }
  if (new URL(issuer).href !== new URL(authorizationServerUrl).href) {
    throw new Error('OAuth issuer mismatch')
  }
  const selected = await selectResourceURL(url, discoveryProvider, resourceMetadata)
  const resource = selected && resourceMetadata?.resource
  if (resource) {
    checkAddress(resource)
  }
  const scopes = new Set(scope?.split(/\s+/) ?? resourceMetadata?.scopes_supported)
  if (metadata.scopes_supported?.includes('offline_access')) {
    scopes.add('offline_access')
  }
  // Store only the fields used by the SDK, never arbitrary metadata extensions.
  const server: OAuthServer = {
    issuer,
    issuerRequired,
    resource,
    scope: [...scopes].join(' ') || undefined,
    metadata: {
      issuer,
      authorization_endpoint,
      token_endpoint,
      registration_endpoint,
      response_types_supported: metadata.response_types_supported,
      code_challenge_methods_supported: metadata.code_challenge_methods_supported,
      token_endpoint_auth_methods_supported: metadata.token_endpoint_auth_methods_supported,
      client_id_metadata_document_supported: metadata.client_id_metadata_document_supported,
    },
  }
  return { server }
}

function supportsDocument(origin: string, metadata: OAuthMetadata) {
  const { protocol, hostname } = new URL(origin)
  return (
    metadata.client_id_metadata_document_supported &&
    protocol === 'https:' &&
    hostname !== 'localhost'
  )
}

export async function detectSignIn(url: string, origin: string): Promise<SignInSupport> {
  try {
    const { server, fallback } = await discover(url)
    if (!server) {
      return fallback
    }
    const { metadata } = server
    return {
      kind: 'oauth',
      setup:
        supportsDocument(origin, metadata) || metadata.registration_endpoint
          ? 'automatic'
          : 'manual',
      host: new URL(metadata.authorization_endpoint).host,
    }
  } catch {
    return { kind: 'unknown' }
  }
}

function registrationMetadata(origin: string, methods: string[] = []) {
  const method = methods.includes('none')
    ? 'none'
    : (['client_secret_basic', 'client_secret_post'].find((m) => methods.includes(m)) ?? 'none')
  return {
    client_name: implementation.name,
    redirect_uris: [origin + SIGN_IN_CALLBACK_PATH],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: method,
  }
}

export function clientMetadata(origin: string) {
  return { ...registrationMetadata(origin), client_id: origin + '/oauth/client-metadata.json' }
}

async function identify(
  server: OAuthServer,
  origin: string,
  saved: OAuthClient | null,
): Promise<OAuthClient> {
  const { issuer, metadata } = server
  const redirectUri = origin + SIGN_IN_CALLBACK_PATH
  if (saved?.kind === 'manual') {
    if (saved.secret && saved.issuer && saved.issuer !== issuer) {
      throw new AppDetailsNeededError()
    }
    return { ...saved, issuer, redirectUri }
  }
  if (supportsDocument(origin, metadata)) {
    return { kind: 'cimd', id: clientMetadata(origin).client_id, issuer, redirectUri }
  }
  if (saved?.kind === 'dynamic' && saved.issuer === issuer && saved.redirectUri === redirectUri) {
    return saved
  }
  if (!metadata.registration_endpoint) {
    throw new AppDetailsNeededError()
  }
  const registered = await registerClient(issuer, {
    metadata,
    clientMetadata: registrationMetadata(origin, metadata.token_endpoint_auth_methods_supported),
    scope: server.scope,
    async fetchFn(url, init) {
      const response = await oauthFetch(url, init)
      if (
        response.status >= 400 &&
        response.status < 500 &&
        ![408, 429].includes(response.status)
      ) {
        throw new AppDetailsNeededError()
      }
      return response
    },
  })
  return {
    kind: 'dynamic',
    issuer,
    redirectUri,
    id: registered.client_id,
    secret: registered.client_secret,
    method: registered.token_endpoint_auth_method,
  }
}

const googleIssuer = 'https://accounts.google.com'

export async function beginAuthorization(
  url: string,
  origin: string,
  state: string,
  saved: OAuthClient | null,
) {
  const { server } = await discover(url)
  if (!server) {
    throw new Error('OAuth unavailable')
  }
  const client = await identify(server, origin, saved)
  const { authorizationUrl, codeVerifier } = await startAuthorization(server.issuer, {
    metadata: server.metadata,
    clientInformation: { client_id: client.id },
    redirectUrl: origin + SIGN_IN_CALLBACK_PATH,
    resource: server.resource,
    scope: client.scope ?? server.scope,
    state,
  })
  if (server.issuer === googleIssuer) {
    // Google leaves these out of its metadata. Without them it gives no refresh token, or gives
    // one only the first time, and access ends after an hour.
    authorizationUrl.searchParams.set('access_type', 'offline')
    authorizationUrl.searchParams.set('prompt', 'consent')
  }
  return { url: authorizationUrl.href, server, client, verifier: codeVerifier }
}

const permanentErrors = new Set([
  'invalid_grant',
  'invalid_client',
  'unauthorized_client',
  'bad_refresh_token',
  'incorrect_client_credentials',
])

function tokenRequest(server: OAuthServer, client: OAuthClient) {
  if (client.issuer !== server.issuer || server.metadata.issuer !== server.issuer) {
    throw new Error('OAuth issuer mismatch')
  }
  return {
    metadata: server.metadata,
    resource: server.resource,
    clientInformation: {
      client_id: client.id,
      client_secret: client.secret,
      token_endpoint_auth_method: client.method,
    },
    async fetchFn(url: string | URL, init?: RequestInit) {
      const response = await oauthFetch(url, init)
      // These statuses are always transient, regardless of the OAuth error body.
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        throw new Error('OAuth unavailable')
      }
      // GitHub can return OAuth errors with HTTP 200. Inspect the bounded JSON
      // before the SDK parses a successful response as tokens.
      const body: unknown = await response.clone().json().catch(() => null)
      if (body && typeof body === 'object' && 'error' in body) {
        if (typeof body.error === 'string' && permanentErrors.has(body.error)) {
          throw new PermanentOAuthError()
        }
        throw new Error('OAuth token request failed')
      }
      return response
    },
  }
}

function validateTokens(tokens: OAuthTokens) {
  const lifetime = tokens.expires_in
  if (
    !tokens.access_token.trim() ||
    tokens.token_type.toLowerCase() !== 'bearer' ||
    (lifetime !== undefined && (lifetime < 0 || !Number.isSafeInteger(lifetime * 1000)))
  ) {
    throw new Error('Invalid OAuth token response')
  }
  return tokens
}

export async function exchangeCode(
  server: OAuthServer,
  client: OAuthClient,
  code: string,
  verifier: string,
) {
  if (!client.redirectUri) {
    throw new Error('Missing OAuth redirect')
  }
  const tokens = await exchangeAuthorization(server.issuer, {
    ...tokenRequest(server, client),
    authorizationCode: code,
    codeVerifier: verifier,
    redirectUri: client.redirectUri,
  })
  return validateTokens(tokens)
}

export async function refreshTokens(
  server: OAuthServer,
  client: OAuthClient,
  refreshToken: string,
) {
  try {
    const tokens = await refreshAuthorization(server.issuer, {
      ...tokenRequest(server, client),
      refreshToken,
    })
    return validateTokens(tokens)
  } catch (error) {
    if (error instanceof PermanentOAuthError) {
      throw error
    }
    throw new Error('OAuth renewal failed', { cause: error })
  }
}
