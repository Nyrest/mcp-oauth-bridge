import { timingSafeEqual } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { encrypt } from './crypto'
import { getDb } from './db'
import { clientSelection, oauthClientResource, upstream, upstreamOAuth } from './db/schema'
import { savedCredentials } from './mcp/credentials'
import { clientSchema } from './mcp/oauth-client'
import type { OAuthClient } from './mcp/oauth-client'
import type { Result, UpstreamInput } from './types'
import { openRecord } from './upstream-access'

export function sameSecret(a: string, b: string) {
  const encoder = new TextEncoder()
  const left = encoder.encode(a)
  const right = encoder.encode(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

async function replacementClient(
  input: UpstreamInput['client'],
  saved: string | null,
  reset: boolean,
) {
  if (!reset && input === undefined) {
    return undefined
  }
  const client = await openRecord(saved, clientSchema)
  const manual = client?.kind === 'manual' ? client : null
  if (input === undefined) {
    return manual ? saved : null
  }
  if (input === null) {
    // An explicit null means automatic setup. Keep a usable automatic registration.
    return reset || manual || (saved && !client) ? null : undefined
  }
  const same = manual?.id === input.id ? manual : null
  const scope =
    input.scope === undefined
      ? same?.scope
      : input.scope.split(/\s+/).filter(Boolean).join(' ') || undefined
  // Re-entering a secret (even the same value) authorizes a fresh issuer binding.
  if (same && (input.secret === undefined || (!input.secret && !same.secret))) {
    if (scope !== same.scope) {
      return encrypt(JSON.stringify({ ...same, scope }))
    }
    return reset ? saved : undefined
  }
  const next: OAuthClient = { kind: 'manual', id: input.id, secret: input.secret || undefined, scope }
  return encrypt(JSON.stringify(next))
}

// Called only inside the upstream's queue. Commit the URL and its credentials together.
export async function saveSettings(
  id: string,
  data: UpstreamInput,
  create: boolean,
  storage: DurableObjectStorage,
): Promise<Result<null>> {
  const db = getDb()
  const previous = create
    ? undefined
    : await db.select().from(upstream).where(eq(upstream.id, id)).get()
  if (!create && !previous) {
    return { ok: false, code: 'not_found' }
  }
  const credentials = await savedCredentials(data, previous)
  if (!credentials || typeof credentials === 'string') {
    return { ok: false, code: credentials ?? 'invalid_input' }
  }
  const { name, slug, url } = data
  const oauth = credentials.authType === 'oauth'
  const saved =
    previous?.authType === 'oauth'
      ? await db.select().from(upstreamOAuth).where(eq(upstreamOAuth.upstreamId, id)).get()
      : undefined
  const clientEnc = oauth
    ? await replacementClient(
        data.client,
        saved?.clientEnc ?? null,
        !saved || previous?.url !== url,
      )
    : undefined
  const reset = clientEnc !== undefined || previous?.authType !== credentials.authType
  const values = { name, slug, url, ...credentials, ...(reset && { lastCheckOk: null }) }
  const write = create
    ? db.insert(upstream).values({ id, ...values })
    : db.update(upstream).set(values).where(eq(upstream.id, id))
  const clear = db.delete(upstreamOAuth).where(eq(upstreamOAuth.upstreamId, id))
  try {
    if (clientEnc !== undefined) {
      await db.batch([write, clear, db.insert(upstreamOAuth).values({ upstreamId: id, clientEnc })])
    } else if (saved && !oauth) {
      await db.batch([write, clear])
    } else {
      await write
    }
  } catch (error) {
    if (
      error instanceof Error &&
      String(error.cause).includes('UNIQUE constraint failed: upstream.slug')
    ) {
      return { ok: false, code: 'slug_taken' }
    }
    throw error
  }
  if (reset && previous?.authType === 'oauth') {
    await clearStorage(storage)
  }
  return { ok: true, data: null }
}

export async function clearStorage(storage: DurableObjectStorage) {
  await storage.deleteAlarm()
  await storage.deleteAll()
}

export async function removeServer(
  id: string,
  storage: DurableObjectStorage,
): Promise<Result<null>> {
  const db = getDb()
  const ids = clientSelection.upstreamIds
  const [deleted] = await db.batch([
    db.delete(upstream).where(eq(upstream.id, id)).returning({ id: upstream.id }),
    db
      .update(clientSelection)
      .set({
        upstreamIds: sql`(SELECT json_group_array(value) FROM json_each(${ids}) WHERE value <> ${id})`,
      })
      .where(sql`EXISTS (SELECT 1 FROM json_each(${ids}) WHERE value = ${id})`),
    db
      .update(oauthClientResource)
      .set({
        metadata: sql`json_set(
          ${oauthClientResource.metadata},
          '$.disabledItems',
          json_patch(
            coalesce(json_extract(${oauthClientResource.metadata}, '$.disabledItems'), '{}'),
            json_object(${id}, NULL)
          )
        )`,
      })
      .where(
        sql`EXISTS (SELECT 1 FROM json_each(coalesce(json_extract(${oauthClientResource.metadata}, '$.disabledItems'), '{}')) WHERE key = ${id})`,
      ),
  ])
  await clearStorage(storage)
  return deleted.length ? { ok: true, data: null } : { ok: false, code: 'not_found' }
}
