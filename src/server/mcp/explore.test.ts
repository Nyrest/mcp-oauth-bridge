import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { ErrorCode, LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { z } from 'zod'
import { encrypt } from '../crypto'
import { readDetails } from '../calls'
import { getDb } from '../db'
import { ensureMigrated } from '../db/migrate'
import { callLog, callSettings, upstream } from '../db/schema'
import {
  callServerTool,
  getServerPrompt,
  listServerItems,
  readServerResource,
} from '../fns/explore'

const bindings = vi.hoisted(() => ({ APP_SECRET: 'test-only-secret'.repeat(3) }))
const pending: Promise<unknown>[] = []
vi.mock('cloudflare:workers', () => ({
  env: bindings,
  waitUntil: (promise: Promise<unknown>) => pending.push(promise),
}))
vi.mock('../middleware', () => ({ requireOwner: 'owner' }))
let browser: AbortController
vi.mock('@tanstack/react-start/server', () => ({
  getRequest: () => new Request('https://bridge.test/', { signal: browser.signal }),
}))
vi.mock('@tanstack/react-start', () => ({
  createServerFn: (options: object) => ({
    middleware(guards: unknown[]) {
      expect(guards).toEqual(['owner'])
      return this
    },
    handler: vi.fn(),
    validator(validate: (value: unknown) => object | null) {
      return {
        handler:
          <T>(fn: (ctx: { data: object | null }) => Promise<T>) =>
          ({ data }: { data: unknown }) => {
            expect(options).toEqual({ method: 'POST' })
            return fn({ data: validate(data) })
          },
      }
    },
  }),
}))

const id = 'saved'
const url = 'https://example.test/mcp'
const uri = 'file:///a'
const data = { id, name: 'run', arguments: { nested: [false, null] } }
const _meta = { ignored: true }

beforeAll(async () => {
  const proxy = await getPlatformProxy<Env>({ persist: false, remoteBindings: false })
  Object.assign(bindings, { DB: proxy.env.DB })
  await ensureMigrated(proxy.env.DB)
  return () => proxy.dispose()
}, 15_000)

beforeEach(async () => {
  browser = new AbortController()
  const db = getDb()
  await db.batch([db.delete(upstream), db.delete(callLog), db.delete(callSettings)])
  await getDb()
    .insert(upstream)
    .values({
      id,
      url,
      name: 'Saved',
      slug: 'saved',
      enabled: false,
      tokenEnc: await encrypt('saved-token'),
    })
})

afterEach(async () => {
  await Promise.all(pending.splice(0))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function records() {
  await Promise.all(pending.splice(0))
  return getDb().select().from(callLog)
}

const message = z.object({
  method: z.string(),
  id: z.number().optional(),
  params: z.object({ cursor: z.string().optional() }).passthrough().optional(),
})

function serve(
  capabilities: object,
  reply: (method: string, cursor?: string) => object | Promise<object>,
) {
  const calls: z.infer<typeof message>[] = []
  vi.stubGlobal('fetch', async (address: URL, init: RequestInit) => {
    expect(String(address)).toBe(url)
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer saved-token')
    if (init.method === 'GET') {
      return new Response(null, { status: 405 })
    }
    const request = message.parse(JSON.parse(String(init.body)))
    calls.push(request)
    if (request.id === undefined) {
      return new Response(null, { status: 202 })
    }
    const result =
      request.method === 'initialize'
        ? {
            protocolVersion: LATEST_PROTOCOL_VERSION,
            serverInfo: { name: 'example', version: '1' },
            instructions: 'Hello',
            capabilities,
          }
        : await reply(request.method, request.params?.cursor)
    return Response.json({
      jsonrpc: '2.0',
      id: request.id,
      ...('error' in result ? result : { result }),
    })
  })
  return calls
}

function saved() {
  return getDb().select().from(upstream).where(eq(upstream.id, id)).get()
}

const all = { tools: {}, prompts: {}, resources: {} }
it('logs owner calls against the saved server and keeps the original result', async () => {
  await getDb().insert(callSettings).values({ id: 1, record: true, details: true, days: 30 })
  const result = {
    content: [{ type: 'text', text: 'answer' }],
    structuredContent: { count: 1 },
    isError: false,
  }
  serve(all, () => result)
  await callServerTool({ data })
  const rows = await records()
  expect(rows).toMatchObject([
    {
      clientId: null,
      appName: null,
      upstreamId: id,
      serverName: 'Saved',
      tool: 'run',
      outcome: 'ok',
    },
  ])
  expect(await readDetails(rows[0])).toEqual({
    input: { text: JSON.stringify(data.arguments), shortened: false },
    output: { text: JSON.stringify(result), shortened: false },
    unreadable: false,
  })
})

it('lists all pages on a disabled server and saves the check counts', async () => {
  const schema = { type: 'object' }
  serve(all, (method, cursor) => {
    const page = cursor ? {} : { nextCursor: 'next' }
    const name = cursor ?? 'first'
    switch (method) {
      case 'tools/list':
        return {
          ...page,
          tools: [
            {
              name,
              _meta,
              inputSchema: schema,
              outputSchema: schema,
              title: cursor,
              annotations: { title: 'hint', readOnlyHint: false, destructiveHint: true },
            },
          ],
        }
      case 'prompts/list':
        return { ...page, prompts: [{ name, arguments: [{ name: 'arg', _meta }] }] }
      case 'resources/list':
        return { ...page, resources: [{ name, uri, size: 0, _meta }] }
      case 'resources/templates/list':
        return { ...page, resourceTemplates: [{ name, uriTemplate: 'file:///{a}', _meta }] }
      default:
        throw new Error(method)
    }
  })
  const names = ['first', 'next']
  expect(await listServerItems({ data: { id } })).toStrictEqual({
    ok: true,
    data: {
      ok: true,
      ms: expect.any(Number),
      value: {
        instructions: 'Hello',
        tools: names.map((name) => ({
          name,
          title: name === 'first' ? 'hint' : name,
          inputSchema: schema,
          outputSchema: schema,
          readOnly: false,
          destructive: true,
        })),
        prompts: names.map((name) => ({ name, arguments: [{ name: 'arg', required: false }] })),
        resources: names.map((name) => ({ name, uri, size: 0 })),
        templates: names.map((name) => ({ name, uriTemplate: 'file:///{a}' })),
      },
    },
  })
  expect(await saved()).toMatchObject({
    lastCheckOk: true,
    lastCheckAt: expect.any(Number),
    lastCheckCounts: { tools: 2, prompts: 2, resources: 2 },
  })
})

it('skips undeclared capabilities and tolerates a missing templates method', async () => {
  const calls = serve({ tools: {} }, () => ({ tools: [] }))
  expect(await listServerItems({ data: { id } })).toMatchObject({
    data: { ok: true, value: { prompts: [], resources: [], templates: [] } },
  })
  expect(calls.map((c) => c.method)).toEqual([
    'initialize',
    'notifications/initialized',
    'tools/list',
  ])
  serve({ resources: {} }, (method) =>
    method === 'resources/list'
      ? { resources: [] }
      : {
          error: { code: ErrorCode.MethodNotFound, message: 'not supported' },
        },
  )
  expect(await listServerItems({ data: { id } })).toMatchObject({
    data: { ok: true, value: { templates: [] } },
  })
})

it('preserves tool errors and all block types, strips metadata and requests progress', async () => {
  const blocks = [
    { type: 'text', text: 'oops' },
    { type: 'image', data: 'YQ==', mimeType: 'image/png' },
    { type: 'audio', data: 'Yg==', mimeType: 'audio/wav' },
  ]
  const link = { uri, name: 'file', description: 'A file', title: 'File' }
  const calls = serve(all, () => ({
    _meta,
    isError: true,
    structuredContent: { child: { _meta, count: 1 } },
    content: [
      ...blocks.map((block) => ({ ...block, _meta })),
      { type: 'resource', resource: { uri, text: 'embedded', _meta } },
      { type: 'resource_link', ...link, _meta },
    ],
  }))
  expect(await callServerTool({ data })).toStrictEqual({
    ok: true,
    data: {
      ok: true,
      ms: expect.any(Number),
      value: {
        isError: true,
        structured: { child: { count: 1 } },
        content: [
          ...blocks,
          { type: 'resource', resource: { uri, text: 'embedded' } },
          { type: 'link', ...link },
        ],
      },
    },
  })
  expect(calls.at(-1)?.params).toEqual({
    name: 'run',
    arguments: data.arguments,
    _meta: { progressToken: expect.any(Number) },
  })
  expect(await records()).toMatchObject([{ outcome: 'error' }])
})

it('maps read contents and prompt messages', async () => {
  const contents = [
    { uri, text: '' },
    { uri, blob: 'YQ==', mimeType: 'image/png' },
  ]
  const content = { type: 'text', text: 'hello' }
  serve(all, (method) =>
    method === 'resources/read'
      ? {
          contents: contents.map((item) => ({ ...item, _meta })),
        }
      : { messages: [{ role: 'assistant', content: { ...content, _meta } }] },
  )
  expect(await readServerResource({ data: { id, uri } })).toStrictEqual({
    ok: true,
    data: { ok: true, ms: expect.any(Number), value: contents },
  })
  expect(await getServerPrompt({ data: { id, name: 'ask', arguments: {} } })).toStrictEqual({
    ok: true,
    data: {
      ok: true,
      ms: expect.any(Number),
      value: {
        messages: [{ role: 'assistant', content }],
      },
    },
  })
  expect(await records()).toEqual([])
})

it('reports a bounded rejection without replay and treats list errors as failed checks', async () => {
  await getDb().insert(callSettings).values({ id: 1, record: true, details: true, days: 30 })
  const calls = serve({ tools: {} }, () => ({
    error: { code: ErrorCode.InvalidParams, message: 'x'.repeat(2100) },
  }))
  expect(await callServerTool({ data })).toMatchObject({
    data: { ok: false, reason: 'rejected', detail: 'x'.repeat(2000) },
  })
  expect(calls.filter((c) => c.method === 'tools/call')).toHaveLength(1)
  expect(await listServerItems({ data: { id } })).toMatchObject({
    data: { ok: false, reason: 'unknown' },
  })
  expect(await saved()).toMatchObject({ lastCheckOk: false, lastCheckCounts: null })
  const rows = await records()
  expect(rows).toMatchObject([{ outcome: 'error' }])
  expect((await readDetails(rows[0])).output?.text).toBe('x'.repeat(2100))
})

it('reports unreachable and signed-out servers', async () => {
  const calls = serve(all, () => {
    throw new TypeError('offline')
  })
  expect(await callServerTool({ data })).toMatchObject({ data: { reason: 'unreachable' } })
  expect(calls.filter((c) => c.method === 'tools/call')).toHaveLength(1)
  await getDb().update(upstream).set({ authType: 'oauth' }).where(eq(upstream.id, id))
  expect(await listServerItems({ data: { id } })).toMatchObject({ data: { reason: 'signed_out' } })
  expect(await records()).toMatchObject([{ outcome: 'failed' }])
})

it('rejects invalid input, address overrides and unknown ids before connecting', async () => {
  const calls = serve(all, () => ({}))
  const invalid = { ok: false, code: 'invalid_input' }
  expect(await listServerItems({ data: { id: '' } })).toEqual(invalid)
  const override = { ...data, url: 'https://other.test' }
  expect(await callServerTool({ data: override })).toEqual(invalid)
  expect(await listServerItems({ data: { id: 'unknown' } })).toEqual({
    ok: false,
    code: 'not_found',
  })
  expect(calls).toEqual([])
})

it('never starts a tool after the browser has disconnected', async () => {
  const calls = serve(all, () => ({ content: [] }))
  browser.abort()
  expect(await callServerTool({ data })).toMatchObject({ data: { ok: false, reason: 'timeout' } })
  expect(calls).toEqual([])
})

it('cancels the in-flight call and closes the client when the browser disconnects', async () => {
  const close = vi.spyOn(Client.prototype, 'close')
  const calls = serve(all, () => {
    browser.abort()
    return { content: [] }
  })
  expect(await callServerTool({ data })).toMatchObject({ data: { ok: false, reason: 'timeout' } })
  expect(calls.at(-1)).toMatchObject({
    method: 'notifications/cancelled',
    params: { requestId: calls.find((c) => c.method === 'tools/call')?.id },
  })
  expect(close).toHaveBeenCalledOnce()
  expect(await records()).toMatchObject([{ outcome: 'canceled' }])
})
