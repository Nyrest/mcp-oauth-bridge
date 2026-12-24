import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '../db'
import { upstream } from '../db/schema'
import { connectionDetails, savedCredentials, upstreamView, validAddress } from '../mcp/credentials'
import type { SavedUpstream } from '../mcp/credentials'
import { detectSignIn } from '../mcp/oauth-client'
import { upstreamAuth } from '../upstream-access'
import { slugError } from '../mcp/naming'
import { checkConnection } from '../mcp/upstream-client'
import { requireOwner } from '../middleware'
import type { Result, SignInSupport, TestResult, UpstreamInput, UpstreamView } from '../types'

const byId = z.object({ id: z.string().min(1) })
const fieldValue = z.string().regex(/^[\t\u0020-\u007e\u0080-\u00ff]*$/)
const input = z.object({
  name: z.string().trim().min(1),
  slug: z.string(),
  url: z.string().trim(),
  authType: z.enum(['token', 'oauth']).optional(),
  client: z.object({ id: z.string().trim().min(1), secret: z.string().optional() }).nullish(),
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

function validate<T>(schema: z.ZodType<T, T>) {
  return (value: T) => schema.safeParse(value).data ?? null
}

function view(row: SavedUpstream) {
  return upstreamView(row, new URL(getRequest().url).origin)
}

function byIdentifier(id: string) {
  return getDb().select().from(upstream).where(eq(upstream.id, id)).get()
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
    if (!credentials) {
      return { ok: false, code: 'invalid_input' }
    }
    const result = await checkConnection(connectionDetails({ ...credentials, id: row?.id, url }))
    if (row) {
      await getDb()
        .update(upstream)
        .set({
          lastCheckAt: Date.now(),
          lastCheckOk: result.ok,
          lastCheckCounts: result.ok ? result.counts : null,
        })
        .where(eq(upstream.id, row.id))
    }
    return { ok: true, data: result }
  })
