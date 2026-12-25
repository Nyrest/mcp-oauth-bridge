import { oauthProviderResourceClient } from '@better-auth/oauth-provider/resource-client'
import { waitUntil } from 'cloudflare:workers'
import { and, eq, sql } from 'drizzle-orm'
import { getAuth } from './auth'
import { getDb } from './db'
import {
  clientSelection,
  oauthClient,
  oauthClientResource as link,
  oauthConsent,
  upstream,
} from './db/schema'
import { parseAppDisabledItems } from '@/lib/disabled-items'
import type { AppDisabledItems } from '@/lib/disabled-items'
import { readExtensions } from './mcp/connection-state'
import type { ClientExtensions } from './mcp/upstream-client'
import type { McpAccess } from './types'

export type McpRequestAccess = McpAccess & {
  connectionId: string
  /** Valid direct grant, but the original server has been deleted. */
  missing?: boolean
  /** Extensions the client declared at `initialize`, saved for later stateless requests. */
  clientExtensions?: ClientExtensions
  /** Items disabled for this specific app connection, keyed by upstream ID. */
  appDisabledItems?: AppDisabledItems
}

export async function verifyMcpRequest(
  request: Request,
  target: { kind: 'unified' } | { kind: 'single'; slug: string },
): Promise<McpRequestAccess | Response> {
  const { origin, pathname } = new URL(request.url)
  const path = target.kind === 'single' ? `/mcp/${target.slug}` : '/mcp'
  const unauthorized = () =>
    new Response(null, {
      status: 401,
      headers: {
        'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${pathname}"`,
      },
    })
  if (pathname !== path || !request.headers.has('Authorization')) {
    return unauthorized()
  }

  const resource = origin + path
  const verifier = oauthProviderResourceClient(await getAuth(request)).getActions()
  const payload = await verifier
    .verifyAccessTokenRequest(request, {
      verifyOptions: { audience: resource, issuer: origin, typ: 'at+jwt' },
      requiredScopes: ['mcp'],
    })
    .catch(() => null)
  if (
    !payload?.sub ||
    typeof payload.client_id !== 'string' ||
    typeof payload.connection_id !== 'string'
  ) {
    return unauthorized()
  }
  const db = getDb()
  const clientId = payload.client_id
  const [connection] = await db
    .select({
      id: link.id,
      upstreamIds: clientSelection.upstreamIds,
      grantedId: sql<string | null>`json_extract(${link.metadata}, '$.upstreamId')`,
      currentId:
        target.kind === 'single'
          ? sql<string | null>`(select ${upstream.id} from ${upstream} where ${upstream.slug} = ${target.slug})`
          : sql<null>`null`,
      lastUsedAt: sql<number | null>`json_extract(${link.metadata}, '$.lastUsedAt')`,
      clientExtensions: sql<
        string | null
      >`json_extract(${link.metadata}, '$.clientExtensions')`,
      disabledItems: sql<string | null>`json_extract(${link.metadata}, '$.disabledItems')`,
    })
    .from(link)
    .innerJoin(oauthClient, eq(oauthClient.clientId, link.clientId))
    .innerJoin(oauthConsent, eq(oauthConsent.clientId, link.clientId))
    .leftJoin(clientSelection, eq(clientSelection.clientId, link.clientId))
    .where(
      and(
        eq(link.id, payload.connection_id),
        eq(link.resourceId, resource),
        eq(link.clientId, clientId),
        eq(oauthClient.disabled, false),
        eq(oauthConsent.userId, payload.sub),
        // The SQLite adapter stringifies the array before Drizzle JSON encoding.
        sql`json_extract(json_extract(${oauthConsent.resources}, '$'), '$[0]') = ${resource}`,
      ),
    )
  if (!connection) {
    return unauthorized()
  }
  if (target.kind === 'single') {
    // Only a valid grant can reveal that the server is gone. Reusing its
    // slug never transfers that grant to a different upstream.
    if (!connection.grantedId) {
      return unauthorized()
    }
    if (connection.currentId === null) {
      return { clientId, connectionId: connection.id, target, missing: true }
    }
    if (connection.currentId !== connection.grantedId) {
      return unauthorized()
    }
  }

  const now = Date.now()
  if (!connection.lastUsedAt || now - connection.lastUsedAt >= 60_000) {
    waitUntil(
      db
        .update(link)
        .set({
          metadata: sql`json_set(${link.metadata}, '$.lastUsedAt', ${now})`,
        })
        .where(eq(link.id, connection.id))
        .run()
        .catch(() => {
          // oxlint-disable-next-line no-console -- Workers structured logging
          console.warn(JSON.stringify({ event: 'client_last_used_failed', clientId }))
        }),
    )
  }
  const appDisabledItems = parseAppDisabledItems(connection.disabledItems)
  return {
    clientId,
    connectionId: connection.id,
    clientExtensions: readExtensions(connection.clientExtensions),
    ...(appDisabledItems && { appDisabledItems }),
    target:
      target.kind === 'single'
        ? target
        : { kind: 'unified', upstreamIds: connection.upstreamIds ?? [] },
  }
}
