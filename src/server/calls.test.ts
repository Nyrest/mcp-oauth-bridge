import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { expireCalls, recordCall } from './calls'
import { decrypt } from './crypto'
import { getDb } from './db'
import { ensureMigrated } from './db/migrate'
import { callLog, callSettings, callUsage, oauthClient } from './db/schema'
import {
  clearCalls,
  getCallDetails,
  getCallSettings,
  getCallUsage,
  listCalls,
  listCallSources,
  updateCallSettings,
} from './fns/calls'
import { callLimits } from './types'
import type { Result } from './types'

const bindings = vi.hoisted(() => ({ APP_SECRET: '' }))
vi.mock('cloudflare:workers', () => ({ env: bindings }))
vi.mock('./middleware', () => ({ requireOwner: 'owner' }))
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    let validate: ((value: unknown) => object | null) | undefined
    return {
      middleware(guards: unknown[]) {
        expect(guards).toEqual(['owner'])
        return this
      },
      validator(fn: typeof validate) {
        validate = fn
        return this
      },
      handler<T>(fn: (ctx: { data: unknown }) => Promise<Result<T>>) {
        return (options?: { data: unknown }) => fn({ data: validate?.(options?.data) })
      },
    }
  },
}))

beforeAll(async () => {
  const proxy = await getPlatformProxy<Env>({ persist: false, remoteBindings: false })
  Object.assign(bindings, { DB: proxy.env.DB })
  await ensureMigrated(proxy.env.DB)
  return () => proxy.dispose()
}, 15_000)

beforeEach(async () => {
  bindings.APP_SECRET = 'a'.repeat(32)
  const db = getDb()
  await db.batch([
    db.delete(callLog),
    db.delete(callSettings),
    db.delete(callUsage),
    db.delete(oauthClient),
  ])
})

afterEach(() => {
  vi.restoreAllMocks()
})

function unwrap<T>(result: Result<T>) {
  if (!result.ok) {
    throw new Error(result.code)
  }
  return result.data
}

const defaults = {
  record: true,
  details: false,
  days: 30,
  maxCalls: 100_000,
  maxMegabytes: 100,
  detailKilobytes: 32,
}
const unlimited = { ...defaults, days: null, maxCalls: null, maxMegabytes: null }
const call = {
  clientId: 'client',
  upstream: { id: 's', name: 'Saved' },
  tool: 'find',
  outcome: 'ok',
  input: { query: 'private input' },
  output: { content: [{ type: 'text', text: 'private answer' }], isError: false },
} as const
const invalid = { ok: false, code: 'invalid_input' }
const missing = { ok: false, code: 'not_found' }

it('defaults to metadata only and measures duration before database work', async () => {
  expect(unwrap(await getCallSettings())).toEqual(defaults)
  expect(unwrap(await getCallUsage())).toEqual({ count: 0, bytes: 0 })
  const startedAt = Date.now() - 1000
  const now = vi.spyOn(Date, 'now').mockReturnValue(startedAt + 123)
  const recording = recordCall({ ...call, startedAt })
  now.mockRestore()
  await recording
  const [row] = await getDb().select().from(callLog)
  expect(row).toMatchObject({ inputEnc: null, outputEnc: null })
  expect(unwrap(await listCalls({ data: {} }))).toEqual({
    calls: [
      {
        id: row.id,
        at: startedAt,
        app: 'client',
        server: 'Saved',
        tool: 'find',
        outcome: 'ok',
        ms: 123,
        hasDetails: false,
      },
    ],
    next: null,
  })
  expect(unwrap(await getCallDetails({ data: { id: row.id } }))).toEqual({
    input: null,
    output: null,
    unreadable: false,
  })
})

it('validates settings, keeps one row and skips recording when disabled', async () => {
  for (const [key, { min, max }] of Object.entries(callLimits)) {
    for (const value of [min, max]) {
      const data = { ...defaults, [key]: value }
      expect(unwrap(await updateCallSettings({ data }))).toEqual(data)
      expect(unwrap(await getCallSettings())).toEqual(data)
    }
    for (const value of [min - 1, max + 1, min + 0.5, '1', undefined]) {
      expect(await updateCallSettings({ data: { ...defaults, [key]: value } })).toEqual(invalid)
    }
  }
  // @ts-expect-error Only retention limits can be null.
  expect(await updateCallSettings({ data: { ...defaults, detailKilobytes: null } })).toEqual(
    invalid,
  )
  const disabled = { ...unlimited, record: false, details: true }
  expect(unwrap(await updateCallSettings({ data: disabled }))).toEqual(disabled)
  const forged = { ...defaults, id: 2 }
  expect(await updateCallSettings({ data: forged })).toEqual(invalid)
  await expect(getDb().insert(callSettings).values(forged).run()).rejects.toThrow()
  expect(await getDb().select().from(callSettings)).toEqual([{ id: 1, ...disabled }])
  await expect(
    getDb()
      .insert(callSettings)
      .values({ id: 2, ...defaults })
      .run(),
  ).rejects.toThrow()
  await recordCall({ ...call, startedAt: Date.now() })
  expect(await getDb().select().from(callLog)).toEqual([])
})

it('keeps metadata when encryption fails', async () => {
  unwrap(await updateCallSettings({ data: { ...defaults, details: true } }))
  bindings.APP_SECRET = ''
  await recordCall({ ...call, startedAt: Date.now() })
  expect(await getDb().select().from(callLog)).toEqual([
    expect.objectContaining({ tool: call.tool, inputEnc: null, outputEnc: null }),
  ])
  await checkUsage(1)
})

it('reports recording failures once without leaking the call or throwing', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  await recordCall({ ...call, startedAt: Date.now(), ms: Number.NaN })
  expect(log.mock.calls).toEqual([[JSON.stringify({ event: 'call_log_failed' })]])
  expect(await getDb().select().from(callLog)).toEqual([])
})

it('uses a separate encryption key, exposes details only on demand and handles rotation', async () => {
  unwrap(await updateCallSettings({ data: { ...defaults, details: true } }))
  await recordCall({ ...call, startedAt: Date.now() })
  const [row] = await getDb().select().from(callLog)
  expect(JSON.stringify(row)).not.toContain('private')
  for (const value of [row.inputEnc, row.outputEnc]) {
    expect(value).toMatch(/^v1\./)
    expect(await decrypt(value ?? '')).toBeNull()
    expect(await decrypt(value ?? '', 'call-details')).toContain('private')
  }
  const [summary] = unwrap(await listCalls({ data: {} })).calls
  expect(summary.hasDetails).toBe(true)
  expect(JSON.stringify(summary)).not.toMatch(/private|input|output|v1\./)
  const data = { id: row.id }
  expect(unwrap(await getCallDetails({ data }))).toEqual({
    input: { text: JSON.stringify(call.input), shortened: false },
    output: { text: JSON.stringify(call.output), shortened: false },
    unreadable: false,
  })
  bindings.APP_SECRET = 'b'.repeat(32)
  expect(unwrap(await getCallDetails({ data }))).toEqual({
    input: null,
    output: null,
    unreadable: true,
  })
})

it('replaces binary data before limiting each detail to 32,000 bytes', async () => {
  unwrap(await updateCallSettings({ data: { ...defaults, details: true } }))
  const large = 'a'.repeat(80_000)
  await recordCall({
    ...call,
    startedAt: Date.now(),
    input: {
      text: large,
      get beyondLimit() {
        throw new Error('Should not serialize the rest of the input')
      },
    },
    output: {
      content: [
        { type: 'image', mimeType: 'image/png', data: large },
        { type: 'resource', resource: { uri: 'file:///a', mimeType: 'audio/wav', blob: large } },
        { type: 'text', text: 'Still visible' + large },
      ],
    },
  })
  const [row] = unwrap(await listCalls({ data: {} })).calls
  const { input, output } = unwrap(await getCallDetails({ data: { id: row.id } }))
  for (const saved of [input, output]) {
    expect(saved?.shortened).toBe(true)
    expect(saved?.text).toHaveLength(32_000)
  }
  expect(output?.text).toContain('image/png, 80000 characters')
  expect(output?.text).toContain('audio/wav, 80000 characters')
  expect(output?.text).toContain('Still visible')
})

it('stops walking a result once its preview is full', async () => {
  unwrap(await updateCallSettings({ data: { ...defaults, details: true } }))
  const late = vi.fn(() => 'unneeded')
  const content = ['x'.repeat(64_000)]
  Object.defineProperty(content, 1, { get: late })
  await recordCall({ ...call, startedAt: Date.now(), output: { content } })
  expect(late).not.toHaveBeenCalled()
  const [row] = unwrap(await listCalls({ data: {} })).calls
  expect(row.hasDetails).toBe(true)
})

it('filters by saved ids and outcomes and offers the latest names after deletion', async () => {
  const db = getDb()
  const startedAt = Date.now() - 1000
  await db.insert(oauthClient).values({
    id: 'old',
    clientId: 'client',
    name: 'Original',
    redirectUris: [],
  })
  await recordCall({ ...call, startedAt })
  await db.update(oauthClient).set({ name: 'Renamed' })
  await recordCall({
    ...call,
    startedAt: startedAt + 1,
    upstream: { id: 's', name: 'Updated' },
    outcome: 'error',
  })
  await db.delete(oauthClient)
  await recordCall({
    ...call,
    startedAt: startedAt + 2,
    clientId: null,
    upstream: null,
    outcome: 'failed',
  })
  const apps = unwrap(await listCalls({ data: { app: 'client' } })).calls
  expect(apps.map(({ app }) => app)).toEqual(['Renamed', 'Original'])
  expect(unwrap(await listCalls({ data: { server: 's' } })).calls).toEqual(apps)
  expect(unwrap(await listCalls({ data: { app: 'owner' } })).calls).toEqual([
    expect.objectContaining({ app: null, server: null, outcome: 'failed' }),
  ])
  expect(unwrap(await listCalls({ data: { problems: true } })).calls).toHaveLength(2)
  expect(unwrap(await listCalls({ data: { problems: true, server: 's' } })).calls).toEqual([
    apps[0],
  ])
  const sources = unwrap(await listCallSources())
  expect(sources.servers).toEqual([{ id: 's', name: 'Updated' }])
  expect(sources.apps).toHaveLength(2)
  expect(sources.apps).toContainEqual({ id: 'client', name: 'Renamed' })
  expect(sources.apps).toContainEqual({ id: 'owner', name: '' })
  await checkUsage(3)
  expect(unwrap(await clearCalls())).toBeNull()
  await checkUsage(0)
  expect(unwrap(await listCallSources())).toEqual({ apps: [], servers: [] })
  expect(await getCallDetails({ data: { id: apps[0].id } })).toEqual(missing)
  expect(await getDb().select().from(callLog)).toEqual([])
})

it('pages past equal timestamps without duplicates even after a new call arrives', async () => {
  const db = getDb()
  const at = Date.now() - 1000
  const rows = Array.from({ length: 52 }, () => ({
    id: crypto.randomUUID(),
    at,
    tool: 'run',
    ms: 2,
    outcome: 'ok' as const,
  }))
  for (let i = 0; i < rows.length; i += 8) {
    await db.insert(callLog).values(rows.slice(i, i + 8))
  }
  await expireCalls()
  const first = unwrap(await listCalls({ data: {} }))
  expect(first.calls).toHaveLength(50)
  expect(first.next).toBeTruthy()
  await recordCall({ ...call, startedAt: Date.now() })
  const last = unwrap(await listCalls({ data: { cursor: first.next ?? '' } }))
  expect(last.next).toBeNull()
  expect([...first.calls, ...last.calls].map(({ id }) => id)).toEqual(
    rows
      .map(({ id }) => id)
      .sort()
      .reverse(),
  )
  expect(await listCalls({ data: { cursor: 'not a cursor' } })).toEqual(invalid)
  expect(await listCalls({ data: { app: '' } })).toEqual(invalid)
  expect(await getCallDetails({ data: { id: '' } })).toEqual(invalid)
})

it('hides expired rows everywhere, prunes daily and immediately on shorter retention', async () => {
  const db = getDb()
  const day = 86_400_000
  const now = Date.now()
  await db.insert(callLog).values(
    [31, 8, 1].map((age) => ({
      id: String(age),
      at: now - age * day,
      tool: 'run',
      ms: 1,
      outcome: 'ok' as const,
      upstreamId: String(age),
      serverName: String(age),
      clientId: age === 31 ? null : 'client',
      appName: age === 31 ? null : 'App',
    })),
  )
  expect(unwrap(await listCalls({ data: {} })).calls.map(({ id }) => id)).toEqual(['1', '8'])
  expect(await getCallDetails({ data: { id: '31' } })).toEqual(missing)
  const sources = unwrap(await listCallSources())
  expect(sources.apps).toEqual([{ id: 'client', name: 'App' }])
  expect(sources.servers.map(({ id }) => id).sort()).toEqual(['1', '8'])
  await expireCalls()
  await checkUsage(2)
  expect(await db.select().from(callLog)).toHaveLength(2)
  unwrap(await updateCallSettings({ data: { ...defaults, days: 7 } }))
  await checkUsage(1)
  expect(await db.select({ id: callLog.id }).from(callLog)).toEqual([{ id: '1' }])
})

async function checkUsage(count: number) {
  const db = getDb()
  const rows = await db.select().from(callLog).orderBy(callLog.at, callLog.id)
  expect(rows).toHaveLength(count)
  let bytes = 0
  for (const row of rows) {
    const stored = Object.values(row)
      .filter((value) => typeof value === 'string')
      .join('')
    const size = 200 + new TextEncoder().encode(stored).length
    expect(row.size).toBe(size)
    bytes += size
  }
  expect(unwrap(await getCallUsage())).toEqual({ count, bytes })
  expect(await db.select().from(callUsage)).toMatchObject([{ count, bytes }])
  return rows
}

it('cuts nested and plain text at whole UTF-8 characters and counts encrypted bytes', async () => {
  unwrap(await updateCallSettings({ data: { ...defaults, details: true, detailKilobytes: 1 } }))
  const prefix = '中'.repeat(332)
  await recordCall({
    ...call,
    startedAt: Date.now(),
    tool: '查询😀',
    input: [prefix + '😀'],
    output: prefix + '😀x',
  })
  const [row] = await checkUsage(1)
  const { input, output } = unwrap(await getCallDetails({ data: { id: row.id } }))
  expect(input).toEqual({ text: '["' + prefix, shortened: true })
  expect(output).toEqual({ text: prefix + '😀', shortened: true })
  await recordCall({ ...call, startedAt: Date.now() + 1, input: '界'.repeat(334) })
  const [, second] = await checkUsage(2)
  expect(unwrap(await getCallDetails({ data: { id: second.id } })).input).toEqual({
    text: '界'.repeat(333),
    shortened: true,
  })
})

it('keeps the newest concurrent calls, breaking ties by id when lowering the count', async () => {
  unwrap(await updateCallSettings({ data: { ...unlimited, maxCalls: 7 } }))
  const now = Date.now()
  await Promise.all(
    Array.from({ length: 30 }, (_, index) =>
      recordCall({ ...call, startedAt: now - (index % 5), tool: String(index) }),
    ),
  )
  const rows = await checkUsage(7)
  expect(rows.map(({ at }) => at)).toEqual([now - 1, ...Array(6).fill(now)])
  unwrap(await updateCallSettings({ data: { ...unlimited, maxCalls: 3 } }))
  expect(await checkUsage(3)).toEqual(rows.slice(-3))
})

it('evicts exactly the oldest prefix for a lower byte cap and for each new write', async () => {
  unwrap(await updateCallSettings({ data: unlimited }))
  const now = Date.now()
  for (const offset of [2, 0, 1]) {
    await recordCall({ ...call, startedAt: now + offset, tool: '表'.repeat(120_000) })
  }
  await checkUsage(3)
  unwrap(await updateCallSettings({ data: { ...unlimited, maxMegabytes: 1 } }))
  expect((await checkUsage(2)).map(({ at }) => at)).toEqual([now + 1, now + 2])
  await recordCall({ ...call, startedAt: now + 3, tool: 'x'.repeat(700_000) })
  expect((await checkUsage(1))[0].at).toBe(now + 3)
  await recordCall({ ...call, startedAt: now + 4, tool: 'x'.repeat(1_000_000) })
  await checkUsage(0)
})

it.each([90, null])('never revives expired calls when changing days to %s', async (days) => {
  const now = Date.now()
  await recordCall({ ...call, startedAt: now })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 31 * 86_400_000)
  expect(unwrap(await getCallUsage())).toEqual({ count: 0, bytes: 0 })
  unwrap(await updateCallSettings({ data: { ...defaults, days } }))
  clock.mockRestore()
  await checkUsage(0)
})

it('keeps old calls visible without limits and heals drift before applying both caps', async () => {
  unwrap(await updateCallSettings({ data: unlimited }))
  expect(unwrap(await getCallSettings())).toEqual(unlimited)
  for (const startedAt of [-1, 2, 3, 4]) {
    await recordCall({ ...call, startedAt, tool: 'x'.repeat(350_000) })
  }
  await expireCalls()
  const rows = await checkUsage(4)
  expect(unwrap(await listCalls({ data: {} })).calls).toHaveLength(4)
  expect(unwrap(await listCallSources()).servers).toHaveLength(1)
  expect((await getCallDetails({ data: { id: rows[0].id } })).ok).toBe(true)
  const db = getDb()
  await db.update(callUsage).set({ count: 999, bytes: 1 })
  await db.update(callSettings).set({ maxMegabytes: 1 })
  await expireCalls()
  expect(await checkUsage(2)).toEqual(rows.slice(-2))
  await db.update(callSettings).set({ maxCalls: 1 })
  await expireCalls()
  expect(await checkUsage(1)).toEqual(rows.slice(-1))
})

// Intercept only batch execution. D1 still prepares and executes the actual queries.
async function observeBatches<T>(
  action: () => Promise<T>,
  options: { failFirst?: boolean; afterBatch?: () => Promise<void> } = {},
) {
  let { failFirst } = options
  const db = getDb().$client
  const batches: D1Result[][] = []
  Object.assign(bindings, {
    DB: {
      prepare: (query: string) => db.prepare(query),
      async batch(statements: D1PreparedStatement[]) {
        if (failFirst) {
          failFirst = false
          throw new Error('row too large')
        }
        const result = await db.batch(statements)
        batches.push(result)
        await options.afterBatch?.()
        return result
      },
    },
  })
  try {
    await action()
    return batches
  } finally {
    Object.assign(bindings, { DB: db })
  }
}

it('retries a rejected details batch once without details', async () => {
  unwrap(await updateCallSettings({ data: { ...defaults, details: true } }))
  const batches = await observeBatches(() => recordCall({ ...call, startedAt: Date.now() }), {
    failFirst: true,
  })
  expect(batches).toHaveLength(1)
  expect((await checkUsage(1))[0]).toMatchObject({ inputEnc: null, outputEnc: null })
})

async function seedThousands(thousands: number) {
  const db = getDb().$client
  const seed = db.prepare(`
    with recursive seq(n) as (values (1) union all select n+1 from seq where n < 1000)
    insert into call_log (id, at, tool, outcome, ms)
    select cast(n + ? as text), n + ?, 'run', 'ok', 1 from seq
  `)
  await db.batch(Array.from({ length: thousands }, (_, i) => seed.bind(i * 1000, i * 1000)))
}

it('keeps expired calls hidden between cleanup batches when disabling age limits', async () => {
  const db = getDb()
  await db.insert(callSettings).values({ ...unlimited, id: 1 })
  await seedThousands(5)
  await expireCalls()
  await db.update(callSettings).set({ days: 1 })
  const batches = await observeBatches(() => updateCallSettings({ data: unlimited }), {
    async afterBatch() {
      expect(unwrap(await listCalls({ data: {} })).calls).toEqual([])
    },
  })
  expect(batches.length).toBeGreaterThan(1)
  expect(unwrap(await getCallSettings())).toEqual(unlimited)
  await checkUsage(0)
})

it('reads a bounded prefix when recording against 20,000 rows', async () => {
  const db = getDb().$client
  await seedThousands(20)
  // Initialize accounting for the direct SQL seed and force eviction on the next insert.
  await getDb()
    .insert(callSettings)
    .values({ ...unlimited, maxCalls: 20_000, id: 1 })
  await expireCalls()
  expect(unwrap(await getCallUsage()).count).toBe(20_000)
  const batches = await observeBatches(() => recordCall({ ...call, startedAt: Date.now() }))
  expect(batches).toHaveLength(1)
  const reads = batches.flat().reduce((total, result) => total + result.meta.rows_read, 0)
  expect(reads).toBeGreaterThan(0)
  expect(reads).toBeLessThan(100)
  expect(unwrap(await getCallUsage()).count).toBe(20_000)
  expect(await db.prepare('select min(at) as oldest from call_log').first()).toEqual({ oldest: 2 })
  unwrap(await updateCallSettings({ data: { ...unlimited, maxCalls: 3 } }))
  expect((await checkUsage(3)).slice(0, 2).map(({ at }) => at)).toEqual([19_999, 20_000])
}, 20_000)
