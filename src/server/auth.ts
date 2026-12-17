import { oauthProvider } from '@better-auth/oauth-provider'
import { passkey } from '@better-auth/passkey'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { jwt } from 'better-auth/plugins'
import { tanstackStartCookies } from 'better-auth/tanstack-start'
import { getAppSecret, getAuthSecret } from './crypto'
import { getDb } from './db'
import * as schema from './db/schema'
import { connectionClaims } from './oauth/connections'
import { prepareAuthorization, scopes } from './oauth/resources'

export async function hasOwner() {
  const [owner] = await getDb().select({ id: schema.user.id }).from(schema.user).limit(1)
  return Boolean(owner)
}

async function buildAuth(request: Request, setup: boolean) {
  const { origin, hostname } = new URL(request.url)
  return betterAuth({
    appName: 'MCP Bridge',
    baseURL: origin,
    secret: await getAuthSecret(),
    database: drizzleAdapter(getDb(), { provider: 'sqlite', schema }),
    emailAndPassword: { enabled: true, disableSignUp: !setup },
    disabledPaths: ['/sign-up/email', '/token', '/oauth2/consent'],
    databaseHooks: {
      user: {
        create: {
          async before() {
            if (!setup || (await hasOwner())) {
              return false
            }
          },
        },
      },
    },
    plugins: [
      passkey({ rpID: hostname, rpName: 'MCP Bridge', origin }),
      jwt({ disableSettingJwtHeader: true, jwt: { issuer: origin } }),
      oauthProvider({
        loginPage: '/sign-in',
        consentPage: '/oauth/consent',
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationRequirePKCE: true,
        grantTypes: ['authorization_code', 'refresh_token'],
        scopes,
        // Public clients can request any registered path. Only the owner's
        // signed consent creates a usable connection for that client and path.
        enforcePerClientResources: false,
        extensions: [{ claims: { accessToken: connectionClaims } }],
      }),
      tanstackStartCookies(),
    ],
  })
}

export function getAuth(request: Request) {
  return buildAuth(request, false)
}

export async function handleAuth({ request }: { request: Request }) {
  if (!getAppSecret()) {
    return new Response(null, { status: 503 })
  }
  const { pathname } = new URL(request.url)
  const authorize =
    request.method === 'GET' && pathname.replace(/\/+$/, '') === '/api/auth/oauth2/authorize'
  if (authorize) {
    const prepared = await prepareAuthorization(request)
    if (!prepared) {
      return Response.json({ error: 'invalid_target' }, { status: 400 })
    }
    request = prepared
  }
  const auth = await getAuth(request)
  const response = await auth.handler(request)
  const location = response.headers.get('location')
  if (authorize && (location?.startsWith('/sign-in?') || location?.startsWith('/oauth/consent?'))) {
    // TanStack serializes repeated ba_param fields as a single JSON array,
    // which invalidates the provider signature. Preserve the exact query
    // through both the sign-in return URL and the consent route.
    const query = location.slice(location.indexOf('?') + 1)
    const consent = '/oauth/consent?' + new URLSearchParams({ oauth_query: query })
    const next = location.startsWith('/sign-in?')
      ? '/sign-in?' + new URLSearchParams({ redirect: consent })
      : consent
    const headers = new Headers(response.headers)
    headers.set('location', next)
    return new Response(response.body, { status: response.status, headers })
  }
  return response
}

// Only createOwner may use this server-side API. Never expose its handler.
// The single_owner index also enforces this invariant across concurrent requests.
export async function signUpOwner(
  request: Request,
  body: { name: string; email: string; password: string },
) {
  if (await hasOwner()) {
    return null
  }
  const auth = await buildAuth(request, true)
  return auth.api.signUpEmail({ body, headers: request.headers })
}
