import { createServerFn } from '@tanstack/react-start'
import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  clearCallLog,
  keptCalls,
  readCallSettings,
  readCallUsage,
  readDetails,
  saveCallSettings,
} from '../calls'
import { getDb } from '../db'
import { callLog } from '../db/schema'
import { requireOwner } from '../middleware'
import { validate } from '../saved-upstream'
import { callLimits } from '../types'
import type { CallDetails, CallPage, CallSettings, CallSources, CallUsage, Result } from '../types'

const pageSize = 50
const field = z.string().min(1)
const filters = z.strictObject({
  app: field.optional(),
  server: field.optional(),
  problems: z.boolean().optional(),
  cursor: z
    .string()
    .regex(/^(0|[1-9]\d{0,14}):[a-zA-Z0-9_-]+$/)
    .optional(),
})

function within({ min, max }: { min: number; max: number }) {
  return z.int().min(min).max(max)
}

const settings = z.strictObject({
  record: z.boolean(),
  details: z.boolean(),
  days: within(callLimits.days).nullable(),
  maxCalls: within(callLimits.maxCalls).nullable(),
  maxMegabytes: within(callLimits.maxMegabytes).nullable(),
  detailKilobytes: within(callLimits.detailKilobytes),
})

export const listCalls = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(filters))
  .handler(async ({ data }): Promise<Result<CallPage>> => {
    if (!data) {
      return { ok: false, code: 'invalid_input' }
    }
    const { id, at, appName, serverName, tool, outcome, ms, clientId, upstreamId } = callLog
    const cursor = data.cursor?.split(':')
    const calls = await getDb()
      .select({
        id,
        at,
        app: appName,
        server: serverName,
        tool,
        outcome,
        ms,
        hasDetails:
          sql`${callLog.inputEnc} is not null or ${callLog.outputEnc} is not null`.mapWith(Boolean),
      })
      .from(callLog)
      .where(
        and(
          await keptCalls(),
          data.app === 'owner' ? isNull(clientId) : data.app ? eq(clientId, data.app) : undefined,
          data.server ? eq(upstreamId, data.server) : undefined,
          data.problems ? ne(outcome, 'ok') : undefined,
          cursor ? sql`(${at}, ${id}) < (${Number(cursor[0])}, ${cursor[1]})` : undefined,
        ),
      )
      .orderBy(desc(at), desc(id))
      .limit(pageSize + 1)
    const last = calls[pageSize - 1]
    const next = calls.length > pageSize ? `${last.at}:${last.id}` : null
    return { ok: true, data: { calls: calls.slice(0, pageSize), next } }
  })

export const listCallSources = createServerFn({ method: 'GET' })
  .middleware([requireOwner])
  .handler(async (): Promise<Result<CallSources>> => {
    const kept = await keptCalls()
    const { clientId, appName, upstreamId, serverName, at, id } = callLog
    const db = getDb()
    function latest(
      source: typeof clientId | typeof upstreamId,
      name: typeof appName | typeof serverName,
    ) {
      const ranked = db
        .select({
          id: source,
          name,
          rank: sql<number>`row_number() over (partition by ${source} order by ${at} desc, ${id} desc)`.as(
            'rank',
          ),
        })
        .from(callLog)
        .where(kept)
        .as('ranked')
      return db.select({ id: ranked.id, name: ranked.name }).from(ranked).where(eq(ranked.rank, 1))
    }
    const [apps, servers] = await db.batch([
      latest(clientId, appName),
      latest(upstreamId, serverName),
    ])
    return {
      ok: true,
      data: {
        apps: apps.map(({ id, name }) => ({ id: id ?? 'owner', name: name ?? '' })),
        servers: servers.flatMap(({ id, name }) => (id ? [{ id, name: name ?? id }] : [])),
      },
    }
  })

export const getCallDetails = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(z.strictObject({ id: field })))
  .handler(async ({ data }): Promise<Result<CallDetails>> => {
    if (!data) {
      return { ok: false, code: 'invalid_input' }
    }
    const { id, inputEnc, outputEnc } = callLog
    const row = await getDb()
      .select({ inputEnc, outputEnc })
      .from(callLog)
      .where(and(eq(id, data.id), await keptCalls()))
      .get()
    if (!row) {
      return { ok: false, code: 'not_found' }
    }
    return { ok: true, data: await readDetails(row) }
  })

export const getCallSettings = createServerFn({ method: 'GET' })
  .middleware([requireOwner])
  .handler(async (): Promise<Result<CallSettings>> => ({
    ok: true,
    data: await readCallSettings(),
  }))

export const getCallUsage = createServerFn({ method: 'GET' })
  .middleware([requireOwner])
  .handler(async (): Promise<Result<CallUsage>> => ({
    ok: true,
    data: await readCallUsage(),
  }))

export const updateCallSettings = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(settings))
  .handler(async ({ data }): Promise<Result<CallSettings>> => {
    if (!data) {
      return { ok: false, code: 'invalid_input' }
    }
    await saveCallSettings(data)
    return { ok: true, data }
  })

export const clearCalls = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .handler(async (): Promise<Result<null>> => {
    await clearCallLog()
    return { ok: true, data: null }
  })
