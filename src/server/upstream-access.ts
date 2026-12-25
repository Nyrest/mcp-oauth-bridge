import { env } from 'cloudflare:workers'
import { and, eq } from 'drizzle-orm'
import { decrypt } from './crypto'
import { getDb } from './db'
import { upstream, upstreamOAuth } from './db/schema'
import { OAuthTokensSchema } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { z } from 'zod'
import { clientSchema } from './mcp/oauth-client'
import { OAuthUnavailableError } from './mcp/upstream-client'
import type { UpstreamSignIn } from './types'

export function upstreamAuth(id: string) {
  return env.UPSTREAM_AUTH.get(env.UPSTREAM_AUTH.idFromName(id))
}

// These JSON records are written only by the bridge and authenticated by AES-GCM.
export async function openRecord<T>(
  encrypted: string | null,
  schema: z.ZodType<T>,
): Promise<T | null> {
  if (!encrypted) {
    return null
  }
  const plain = await decrypt(encrypted)
  if (!plain) {
    return null
  }
  try {
    return schema.safeParse(JSON.parse(plain)).data ?? null
  } catch {
    return null
  }
}

export async function getSignIn(id: string): Promise<UpstreamSignIn> {
  const row = await getDb()
    .select()
    .from(upstreamOAuth)
    .where(eq(upstreamOAuth.upstreamId, id))
    .get()
  const [client, tokens, pending] = await Promise.all([
    openRecord(row?.clientEnc ?? null, clientSchema),
    openRecord(row?.tokensEnc ?? null, OAuthTokensSchema),
    row?.pendingEnc ? decrypt(row.pendingEnc) : null,
  ])
  const unreadable =
    (row?.clientEnc && !client) || (row?.tokensEnc && !tokens) || (row?.pendingEnc && !pending)
  return {
    state: unreadable ? 'expired' : (row?.status ?? 'signed_out'),
    clientId: client?.kind === 'manual' ? client.id : null,
    hasClientSecret: client?.kind === 'manual' && !!client.secret,
    scope: (client?.kind === 'manual' && client.scope) || null,
  }
}

export async function getAccessToken(id: string, url: string): Promise<string | null> {
  // Match the destination too. A connection may outlive an edit to the server URL.
  const row = await getDb()
    .select({ tokens: upstreamOAuth.tokensEnc, expires: upstreamOAuth.expiresAt })
    .from(upstreamOAuth)
    .innerJoin(upstream, eq(upstream.id, upstreamOAuth.upstreamId))
    .where(
      and(
        eq(upstream.id, id),
        eq(upstream.url, url),
        eq(upstream.authType, 'oauth'),
        eq(upstreamOAuth.status, 'connected'),
      ),
    )
    .get()
  if (!row) {
    return null
  }
  if (!row.tokens) {
    throw new OAuthUnavailableError()
  }
  if (row.expires === null || row.expires > Date.now() + 30_000) {
    return (await openRecord(row.tokens, OAuthTokensSchema))?.access_token ?? null
  }
  return renewAccessToken(id, url)
}

export async function renewAccessToken(
  id: string,
  url: string,
  rejected?: string,
): Promise<string | null> {
  const token = await upstreamAuth(id).renew(rejected, url).catch(() => null)
  // Renewal can expire a revoked grant. Check the resulting state on failure only.
  if (!token && (await getSignIn(id)).state === 'connected') {
    throw new OAuthUnavailableError()
  }
  return token
}
