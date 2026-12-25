import { eq } from 'drizzle-orm'
import type { z } from 'zod'
import { getDb } from './db'
import { upstream } from './db/schema'
import type { SavedUpstream } from './mcp/credentials'

// Shared by the server functions. Those files may export only server functions,
// because the browser bundle keeps their other exports along with what they import.

export function validate<T>(schema: z.ZodType<T, T>) {
  return (value: T) => schema.safeParse(value).data ?? null
}

export function byIdentifier(id: string) {
  return getDb().select().from(upstream).where(eq(upstream.id, id)).get()
}

export async function saveCheck(id: string, counts: SavedUpstream['lastCheckCounts']) {
  await getDb()
    .update(upstream)
    .set({ lastCheckAt: Date.now(), lastCheckOk: counts !== null, lastCheckCounts: counts })
    .where(eq(upstream.id, id))
}
