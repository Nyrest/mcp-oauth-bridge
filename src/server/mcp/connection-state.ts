import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '../db'
import { oauthClientResource as link } from '../db/schema'
import type { SubscriptionStore } from './bridge'
import type { ClientExtensions } from './upstream-client'

// Requests are stateless, so what a client said at `initialize` and the resources it subscribed
// to are kept on its connection record (the OAuth client ↔ endpoint link).

const MAX_EXTENSIONS_BYTES = 8 * 1024
const MAX_SUBSCRIPTIONS = 200
const MAX_URI_LENGTH = 2048

const extensionsSchema = z.record(z.string().max(200), z.looseObject({}))
const subscriptionsSchema = z.array(z.string().max(MAX_URI_LENGTH)).max(MAX_SUBSCRIPTIONS)

function parseJson(text: string | null) {
  if (!text) {
    return undefined
  }
  try {
    const value: unknown = JSON.parse(text)
    return value
  } catch {
    return undefined
  }
}

export function readExtensions(value: unknown): ClientExtensions | undefined {
  const parsed = extensionsSchema.safeParse(typeof value === 'string' ? parseJson(value) : value)
  if (!parsed.success || JSON.stringify(parsed.data).length > MAX_EXTENSIONS_BYTES) {
    return undefined
  }
  return Object.keys(parsed.data).length > 0 ? parsed.data : undefined
}

export function readSubscriptions(value: unknown): string[] {
  const parsed = subscriptionsSchema.safeParse(
    typeof value === 'string' ? parseJson(value) : value,
  )
  return parsed.success ? parsed.data : []
}

async function setField(connectionId: string, field: string, value: unknown) {
  await getDb()
    .update(link)
    .set({
      metadata: sql`json_set(coalesce(${link.metadata}, '{}'), ${`$.${field}`}, json(${JSON.stringify(value ?? null)}))`,
    })
    .where(eq(link.id, connectionId))
    .run()
}

export async function saveExtensions(connectionId: string, extensions: ClientExtensions | undefined) {
  await setField(connectionId, 'clientExtensions', extensions ?? null)
}

export async function loadSubscriptions(connectionId: string) {
  const [row] = await getDb()
    .select({ value: sql<string | null>`json_extract(${link.metadata}, '$.subscriptions')` })
    .from(link)
    .where(eq(link.id, connectionId))
  return readSubscriptions(row?.value ?? null)
}

export function subscriptionStore(connectionId: string): SubscriptionStore {
  async function update(change: (uris: Set<string>) => void) {
    const uris = new Set(await loadSubscriptions(connectionId))
    change(uris)
    await setField(connectionId, 'subscriptions', [...uris].slice(-MAX_SUBSCRIPTIONS))
  }
  return {
    add: (uri) => {
      if (uri.length > MAX_URI_LENGTH) {
        return Promise.reject(new Error('Resource address is too long'))
      }
      return update((uris) => uris.add(uri))
    },
    remove: (uri) => update((uris) => uris.delete(uri)),
  }
}
