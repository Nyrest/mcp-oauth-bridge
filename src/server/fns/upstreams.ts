import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { itemIdSchema, itemKindSchema } from '@/lib/disabled-items'
import { getDb } from '../db'
import { upstream } from '../db/schema'
import { connectionDetails, savedCredentials, upstreamView, validAddress } from '../mcp/credentials'
import type { SavedUpstream } from '../mcp/credentials'
import { detectSignIn } from '../mcp/oauth-client'
import { upstreamAuth } from '../upstream-access'
import { slugError } from '../mcp/naming'
import { checkConnection } from '../mcp/upstream-client'
import { requireOwner } from '../middleware'
import { byIdentifier, saveCheck, validate } from '../saved-upstream'
import type { Result, SignInSupport, TestResult, UpstreamInput, UpstreamView } from '../types'

const byId = z.object({ id: z.string().min(1) })
const fieldValue = z.string().regex(/^[\t\u0020-\u007e\u0080-\u00ff]*$/)
const input = z.object({
  name: z.string().trim().min(1),
  slug: z.string(),
  url: z.string().trim(),
  authType: z.enum(['token', 'oauth']).optional(),
  client: z
    .object({
      id: z.string().trim().min(1),
      secret: z.string().optional(),
      // RFC 6749 scope characters, with any spacing between the values.
      scope: z
        .string()
        .max(4000)
        .regex(/^[\s\u0021\u0023-\u005b\u005d-\u007e]*$/)
        .optional(),
    })
    .nullish(),
  token: fieldValue.optional(),
  headers: z
    .array(
      z.object({
        name: z
          .string()
          .trim()
          .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
        value: fieldValue.nullable(),
      }),
    )
    .optional(),
}) satisfies z.ZodType<UpstreamInput>

const testInput = z.union([
  input.omit({ name: true, slug: true }).extend({ id: byId.shape.id.optional() }),
  byId.strict(),
])

function view(row: SavedUpstream) {
  return upstreamView(row, new URL(getRequest().url).origin)
}

export const listUpstreams = createServerFn({ method: 'GET' })
  .middleware([requireOwner])
  .handler(async (): Promise<Result<UpstreamView[]>> => {
    const rows = await getDb().select().from(upstream).orderBy(upstream.createdAt)
    return { ok: true, data: await Promise.all(rows.map(view)) }
  })

async function save(data: (UpstreamInput & { id?: string }) | null): Promise<Result<UpstreamView>> {
  if (!data) {
    return { ok: false, code: 'invalid_input' }
  }
  const { slug, url, id } = data
  const code = slugError(slug)
  if (code) {
    return { ok: false, code }
  }
  if (!validAddress(url)) {
    return { ok: false, code: 'invalid_url' }
  }
  const key = id ?? crypto.randomUUID()
  const result = await upstreamAuth(key).save(data, !id)
  if (!result.ok) {
    return result
  }
  const row = await byIdentifier(key)
  return row ? { ok: true, data: await view(row) } : { ok: false, code: 'not_found' }
}

export const detectUpstream = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(input.pick({ url: true })))
  .handler(async ({ data }): Promise<Result<SignInSupport>> => {
    if (!data || !validAddress(data.url)) {
      return { ok: false, code: 'invalid_url' }
    }
    return { ok: true, data: await detectSignIn(data.url, new URL(getRequest().url).origin) }
  })

export const startUpstreamSignIn = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(byId))
  .handler(async ({ data, context }): Promise<Result<{ url: string }>> => {
    if (!data) {
      return { ok: false, code: 'invalid_input' }
    }
    try {
      return await upstreamAuth(data.id).start(new URL(getRequest().url).origin, context.session.id)
    } catch {
      return { ok: false, code: 'sign_in_unavailable' }
    }
  })

export const createUpstream = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(input))
  .handler(({ data }) => save(data))

export const updateUpstream = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(input.extend(byId.shape)))
  .handler(({ data }) => save(data))

export const deleteUpstream = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(byId))
  .handler(async ({ data }): Promise<Result<null>> => {
    if (!data) {
      return { ok: false, code: 'invalid_input' }
    }
    return upstreamAuth(data.id).clear()
  })

export const setUpstreamEnabled = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(byId.extend({ enabled: z.boolean() })))
  .handler(async ({ data }): Promise<Result<UpstreamView>> => {
    if (!data) {
      return { ok: false, code: 'invalid_input' }
    }
    const [row] = await getDb()
      .update(upstream)
      .set({ enabled: data.enabled })
      .where(eq(upstream.id, data.id))
      .returning()
    return row ? { ok: true, data: await view(row) } : { ok: false, code: 'not_found' }
  })

const itemsToggle = byId.extend({
  kind: itemKindSchema,
  items: z.array(itemIdSchema).min(1).max(2000),
  enabled: z.boolean(),
})

export const setUpstreamItemsEnabled = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(itemsToggle))
  .handler(async ({ data }): Promise<Result<UpstreamView>> => {
    if (!data) {
      return { ok: false, code: 'invalid_input' }
    }
    const path = `$.${data.kind}`
    const payload = JSON.stringify([...new Set(data.items)])
    const current = sql`coalesce(json_extract(${upstream.disabledItems}, ${path}), '[]')`
    const next = data.enabled
      ? sql`CASE WHEN EXISTS (
          SELECT 1 FROM json_each(${current})
          WHERE value NOT IN (SELECT value FROM json_each(${payload}))
        ) THEN json_set(
          coalesce(${upstream.disabledItems}, '{}'),
          ${path},
          (SELECT json_group_array(value) FROM (
            SELECT value FROM json_each(${current})
            WHERE value NOT IN (SELECT value FROM json_each(${payload}))
            ORDER BY value
          ))
        ) ELSE json_remove(coalesce(${upstream.disabledItems}, '{}'), ${path}) END`
      : sql`json_set(
          coalesce(${upstream.disabledItems}, '{}'),
          ${path},
          (SELECT coalesce(json_group_array(value), json('[]')) FROM (
            SELECT value FROM json_each(${current})
            UNION
            SELECT value FROM json_each(${payload})
            ORDER BY value
          ))
        )`
    const [row] = await getDb()
      .update(upstream)
      .set({ disabledItems: sql`${next}` })
      .where(eq(upstream.id, data.id))
      .returning()
    return row ? { ok: true, data: await view(row) } : { ok: false, code: 'not_found' }
  })

export const testUpstream = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(testInput))
  .handler(async ({ data }): Promise<Result<TestResult>> => {
    if (!data) {
      return { ok: false, code: 'invalid_input' }
    }
    const row = data.id ? await byIdentifier(data.id) : undefined
    if (data.id && !row) {
      return { ok: false, code: 'not_found' }
    }
    const url = 'url' in data ? data.url : row?.url
    if (!url || !validAddress(url)) {
      return { ok: false, code: 'invalid_url' }
    }
    const credentials = 'url' in data ? await savedCredentials(data, row) : row
    if (!credentials || typeof credentials === 'string') {
      return { ok: false, code: credentials ?? 'invalid_input' }
    }
    const result = await checkConnection(connectionDetails({ ...credentials, id: row?.id, url }))
    if (row) {
      await saveCheck(row.id, result.ok ? result.counts : null)
    }
    return { ok: true, data: result }
  })
