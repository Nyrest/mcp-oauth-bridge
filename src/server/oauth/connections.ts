import type { OAuthClaimExtensionInput } from '@better-auth/oauth-provider'
import { and, eq, exists, gt, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '../db'
import {
  clientSelection,
  oauthAccessToken,
  oauthClient,
  oauthClientResource as link,
  oauthConsent,
  oauthRefreshToken,
  upstream,
  verification,
} from '../db/schema'
import type { ConnectedApp, Result } from '../types'
import { parseTarget } from './resources'

// A DCR client survives disconnection. Bind JWTs to a fresh link id so that
// reconnecting the same client never restores access for its old tokens.
export async function connectionClaims({ client, resources }: OAuthClaimExtensionInput) {
  if (resources?.length !== 1) {
    return {}
  }
  const [row] = await getDb()
    .select({ id: link.id })
    .from(link)
    .where(and(eq(link.clientId, client.clientId), eq(link.resourceId, resources[0])))
  return row ? { connection_id: row.id } : {}
}

export const selectionInput = z.array(z.string().min(1)).min(1)

export async function validSelection(ids: string[]) {
  if (!ids.length || new Set(ids).size !== ids.length) {
    return false
  }
  const enabled = await getDb()
    .select({ id: upstream.id })
    .from(upstream)
    .where(eq(upstream.enabled, true))
  const available = new Set(enabled.map((server) => server.id))
  return ids.every((id) => available.has(id))
}

export async function saveConnection(
  clientId: string,
  resourceId: string,
  selection: string[] | string,
) {
  const db = getDb()
  const now = new Date()
  // Better Auth maintains one consent per client and owner. Replace the
  // previous target and its selection together in one D1 transaction.
  await db.batch([
    db.delete(link).where(eq(link.clientId, clientId)),
    db.delete(oauthAccessToken).where(eq(oauthAccessToken.clientId, clientId)),
    db.delete(oauthRefreshToken).where(eq(oauthRefreshToken.clientId, clientId)),
    db.insert(link).values({
      id: crypto.randomUUID(),
      clientId,
      resourceId,
      createdAt: now,
      metadata: typeof selection === 'string' ? { upstreamId: selection } : {},
    }),
    Array.isArray(selection)
      ? db
          .insert(clientSelection)
          .values({ clientId, upstreamIds: selection, updatedAt: now.getTime() })
          .onConflictDoUpdate({
            target: clientSelection.clientId,
            set: { upstreamIds: selection, updatedAt: now.getTime() },
          })
      : db.delete(clientSelection).where(eq(clientSelection.clientId, clientId)),
  ])
}

export function clientIcon(icon: string | null) {
  return icon && z.url({ protocol: /^https$/ }).safeParse(icon).success ? icon : null
}

export async function connectedApps(origin: string, userId: string): Promise<ConnectedApp[]> {
  const db = getDb()
  const now = new Date()
  const activeToken = (token: typeof oauthAccessToken | typeof oauthRefreshToken) =>
    exists(
      db
        .select({ id: token.id })
        .from(token)
        .where(
          and(
            eq(token.clientId, link.clientId),
            eq(token.userId, userId),
            gt(token.expiresAt, now),
            isNull(token.revoked),
          ),
        ),
    )
  const rows = await db
    .select({
      clientId: link.clientId,
      name: oauthClient.name,
      icon: oauthClient.icon,
      resource: link.resourceId,
      connectedAt: link.createdAt,
      lastUsedAt: sql<number | null>`json_extract(${link.metadata}, '$.lastUsedAt')`,
      upstreamIds: clientSelection.upstreamIds,
    })
    .from(link)
    .innerJoin(oauthClient, eq(oauthClient.clientId, link.clientId))
    .leftJoin(clientSelection, eq(clientSelection.clientId, link.clientId))
    .where(
      and(
        eq(oauthClient.disabled, false),
        or(
          exists(
            db
              .select({ id: oauthConsent.id })
              .from(oauthConsent)
              .where(
                and(eq(oauthConsent.clientId, link.clientId), eq(oauthConsent.userId, userId)),
              ),
          ),
          activeToken(oauthAccessToken),
          activeToken(oauthRefreshToken),
        ),
      ),
    )
  const apps: ConnectedApp[] = []
  for (const row of rows) {
    const target = parseTarget(origin, new URLSearchParams({ resource: row.resource }))
    if (!target || !row.connectedAt) {
      continue
    }
    apps.push({
      clientId: row.clientId,
      name: row.name || row.clientId,
      iconUrl: clientIcon(row.icon),
      connectedAt: row.connectedAt.getTime(),
      lastUsedAt: row.lastUsedAt,
      target:
        target.kind === 'single' ? target : { kind: 'unified', upstreamIds: row.upstreamIds ?? [] },
    })
  }
  return apps
}

export async function updateSelection(
  clientId: string,
  upstreamIds: string[],
): Promise<Result<null>> {
  if (!(await validSelection(upstreamIds))) {
    return { ok: false, code: 'invalid_input' }
  }
  const [row] = await getDb()
    .update(clientSelection)
    .set({ upstreamIds, updatedAt: Date.now() })
    .where(eq(clientSelection.clientId, clientId))
    .returning({ id: clientSelection.clientId })
  return row ? { ok: true, data: null } : { ok: false, code: 'not_found' }
}

export async function disconnect(clientId: string): Promise<Result<null>> {
  const db = getDb()
  // Unredeemed authorization codes live alongside non-JSON verifications.
  const [removed] = await db.batch([
    db.delete(link).where(eq(link.clientId, clientId)).returning({ id: link.id }),
    db.delete(oauthAccessToken).where(eq(oauthAccessToken.clientId, clientId)),
    db.delete(oauthRefreshToken).where(eq(oauthRefreshToken.clientId, clientId)),
    db.delete(oauthConsent).where(eq(oauthConsent.clientId, clientId)),
    db.delete(clientSelection).where(eq(clientSelection.clientId, clientId)),
    db.delete(verification).where(sql`case when json_valid(${verification.value}) then
      json_extract(${verification.value}, '$.type') = 'authorization_code' and
      json_extract(${verification.value}, '$.query.client_id') = ${clientId} end`),
  ])
  return removed.length ? { ok: true, data: null } : { ok: false, code: 'not_found' }
}
