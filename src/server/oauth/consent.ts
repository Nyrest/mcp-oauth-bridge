import { verifyOAuthQueryParams } from '@better-auth/oauth-provider'
import { and, eq } from 'drizzle-orm'
import { filterAppDisabledForSelection, parseDisabledItems } from '@/lib/disabled-items'
import type { AppDisabledItems } from '@/lib/disabled-items'
import { getAuth } from '../auth'
import { getAuthSecret } from '../crypto'
import { getDb } from '../db'
import { oauthClient, upstream } from '../db/schema'
import type { Result, UpstreamView } from '../types'
import { clientIcon, saveConnection, validSelection } from './connections'
import { parseTarget } from './resources'

type Server = Pick<UpstreamView, 'id' | 'name' | 'slug' | 'disabledItems'>
type ConsentDetails = {
  appName: string
  appIcon: string | null
  target: { kind: 'unified'; servers: Server[] } | { kind: 'single'; server: Server }
}

async function signedRequest(request: Request, search: string) {
  const { origin } = new URL(request.url)
  const outer = new URLSearchParams(search)
  if (outer.has('oauth_query') && outer.size !== 1) {
    return null
  }
  const query = outer.get('oauth_query') ?? search
  if (!(await verifyOAuthQueryParams(query, await getAuthSecret()))) {
    return null
  }
  const params = new URLSearchParams(query)
  const clientId = params.get('client_id')
  const target = parseTarget(origin, params)
  if (!clientId || !target || !params.get('scope')?.split(' ').includes('mcp')) {
    return null
  }
  return { clientId, query, target, resource: params.get('resource') ?? `${origin}/mcp` }
}

async function enabledServers(slug?: string): Promise<Server[]> {
  const rows = await getDb()
    .select({
      id: upstream.id,
      name: upstream.name,
      slug: upstream.slug,
      disabledItems: upstream.disabledItems,
    })
    .from(upstream)
    .where(and(eq(upstream.enabled, true), slug ? eq(upstream.slug, slug) : undefined))
  return rows.map((row) => ({ ...row, disabledItems: parseDisabledItems(row.disabledItems) }))
}

export async function consentDetails(
  request: Request,
  search: string,
): Promise<Result<ConsentDetails>> {
  const authz = await signedRequest(request, search)
  if (!authz) {
    return { ok: false, code: 'invalid_input' }
  }
  const [client] = await getDb()
    .select({ name: oauthClient.name, icon: oauthClient.icon })
    .from(oauthClient)
    .where(and(eq(oauthClient.clientId, authz.clientId), eq(oauthClient.disabled, false)))
  if (!client) {
    return { ok: false, code: 'not_found' }
  }
  const app = { appName: client.name || authz.clientId, appIcon: clientIcon(client.icon) }
  if (authz.target.kind === 'single') {
    const [server] = await enabledServers(authz.target.slug)
    if (!server) {
      return { ok: false, code: 'not_found' }
    }
    return { ok: true, data: { ...app, target: { kind: 'single', server } } }
  }
  return {
    ok: true,
    data: { ...app, target: { kind: 'unified', servers: await enabledServers() } },
  }
}

export async function decideConsent(
  request: Request,
  data: {
    search: string
    accept: boolean
    upstreamIds?: string[]
    disabledItems?: AppDisabledItems
  },
): Promise<Result<{ redirectTo: string }>> {
  const authz = await signedRequest(request, data.search)
  if (!authz) {
    return { ok: false, code: 'invalid_input' }
  }
  let selection: string | string[] | undefined
  if (data.accept) {
    if (authz.target.kind === 'single') {
      const [server] = await enabledServers(authz.target.slug)
      if (!server) {
        return { ok: false, code: 'not_found' }
      }
      selection = server.id
    } else {
      if (!data.upstreamIds || !(await validSelection(data.upstreamIds))) {
        return { ok: false, code: 'invalid_input' }
      }
      selection = data.upstreamIds
    }
  }
  const auth = await getAuth(request)
  const result = await auth.api.oauth2Consent({
    headers: request.headers,
    body: { accept: data.accept, oauth_query: authz.query },
  })
  if (!result?.url) {
    return { ok: false, code: 'invalid_input' }
  }
  if (selection && new URL(result.url, request.url).searchParams.has('code')) {
    const selectedIds = Array.isArray(selection) ? selection : [selection]
    const disabledItems = filterAppDisabledForSelection(data.disabledItems, selectedIds)
    await saveConnection(authz.clientId, authz.resource, selection, disabledItems)
  }
  return { ok: true, data: { redirectTo: result.url } }
}
