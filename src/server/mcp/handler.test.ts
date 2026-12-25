import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import {
  CallToolRequestSchema,
  CompleteRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  LATEST_PROTOCOL_VERSION,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { eq } from 'drizzle-orm'
import { getDb } from '../db'
import { ensureMigrated } from '../db/migrate'
import { encrypt } from '../crypto'
import { readDetails } from '../calls'
import { mockUpstreamAuth } from '../mock-upstream-auth'
import { z } from 'zod'
import {
  callLog,
  callSettings,
  upstream,
  upstreamOAuth,
  clientSelection,
  oauthClient,
  oauthClientResource,
  oauthResource,
} from '../db/schema'
import { loadSubscriptions } from './connection-state'
import {
  createUpstream,
  deleteUpstream,
  detectUpstream,
  listUpstreams,
  setUpstreamEnabled,
  setUpstreamItemsEnabled,
  startUpstreamSignIn,
  testUpstream,
  updateUpstream,
} from '../fns/upstreams'
import { verifyMcpRequest } from '../mcp-auth'
import type { Result } from '../types'
import { connectionDetails, validAddress } from './credentials'
import { handleMcp } from './handler'

const bindings = vi.hoisted(() => ({ APP_SECRET: 'test-only-secret'.repeat(3) }))
const pending: Promise<unknown>[] = []
vi.mock('cloudflare:workers', () => ({
  env: bindings,
  waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  DurableObject: class {
    constructor(readonly ctx: DurableObjectState, readonly env: Env) {}
  },
}))
vi.mock('../mcp-auth', () => ({ verifyMcpRequest: vi.fn() }))
vi.mock('../middleware', () => ({ requireOwner: 'owner' }))
vi.mock('@tanstack/react-start/server', () => ({
  getRequest: () => new Request('https://bridge.test/dashboard'),
}))
// Run server functions directly with their real validators and an isolated D1.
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
      handler<T>(fn: (ctx: { data: unknown; context: object }) => Promise<Result<T>>) {
        const context = { session: { id: 'owner-session' } }
        return (options?: { data: unknown }) => fn({ data: validate?.(options?.data), context })
      },
    }
  },
}))

beforeAll(async () => {
  const proxy = await getPlatformProxy<Env>({ persist: false, remoteBindings: false })
  const { DB } = proxy.env
  Object.assign(bindings, { DB })
  mockUpstreamAuth(bindings)
  await ensureMigrated(DB)
  return () => proxy.dispose()
}, 15_000)

beforeEach(async () => {
  const db = getDb()
  await db.batch([db.delete(upstream), db.delete(clientSelection), db.delete(callLog), db.delete(callSettings)])
  vi.mocked(verifyMcpRequest).mockImplementation(async (_, target) => ({
    clientId: 'app',
    connectionId: 'conn',
    target:
      target.kind === 'single'
        ? target
        : { kind: 'unified', upstreamIds: ['aa', 'bb', 'off', 'missing'] },
  }))
})

afterEach(async () => {
  await Promise.all(pending.splice(0))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function records() {
  await Promise.all(pending.splice(0))
  return getDb().select().from(callLog).orderBy(callLog.at)
}

function unwrap<T>(result: Result<T>) {
  if (!result.ok) {
    throw new Error(result.code)
  }
  return result.data
}

const address = 'https://aa.test/mcp'
const details = { name: 'Alpha', slug: 'alpha', url: address }
const secrets = {
  token: 'token-secret',
  headers: [
    { name: 'X-Key', value: 'header-secret' },
    { name: 'X-Drop', value: 'discard' },
  ],
}

it('limits addresses to HTTPS or localhost HTTP', () => {
  for (const url of [address, 'http://localhost:7777/mcp']) {
    expect(validAddress(url)).toBe(true)
  }
  for (const url of [
    'http://aa.test',
    'http://localhost.example',
    'ftp://localhost',
    'https://owner:password@aa.test',
    'invalid',
  ]) {
    expect(validAddress(url)).toBe(false)
  }
})

it('validates detection and sign-in requests before contacting an upstream', async () => {
  const { id } = unwrap(await createUpstream({ data: details }))
  const requests = fakeUpstreams()
  expect(await detectUpstream({ data: { url: 'http://aa.test' } })).toEqual({
    ok: false,
    code: 'invalid_url',
  })
  expect(await startUpstreamSignIn({ data: { id: '' } })).toMatchObject({ code: 'invalid_input' })
  expect(await startUpstreamSignIn({ data: { id: 'missing' } })).toMatchObject({ code: 'not_found' })
  expect(await startUpstreamSignIn({ data: { id } })).toMatchObject({ code: 'invalid_input' })
  expect(requests).toHaveLength(0)
  expect(unwrap(await detectUpstream({ data: { url: address } }))).toEqual({ kind: 'open' })
  expect(requests[0].headers.has('Authorization')).toBe(false)
})

it('stores ciphertext only, preserves masked fields, removes omitted headers, and prunes selections', async () => {
  const created = unwrap(await createUpstream({ data: { ...details, ...secrets } }))
  const { id } = created
  expect(created).toMatchObject({
    hasToken: true,
    tokenUnreadable: false,
    headerNames: ['X-Key', 'X-Drop'],
    mcpUrl: 'https://bridge.test/mcp/alpha',
    status: 'unknown',
  })
  expect(JSON.stringify(created)).not.toMatch(/secret|discard|Enc|v1\./)
  expect(await createUpstream({ data: details })).toEqual({ ok: false, code: 'slug_taken' })
  expect(await createUpstream({ data: { ...details, slug: 'api' } })).toMatchObject({
    code: 'slug_reserved',
  })
  expect(await createUpstream({ data: { ...details, url: 'file:///bad' } })).toMatchObject({
    code: 'invalid_url',
  })
  expect(await createUpstream({ data: { ...details, token: 'bad\r\nvalue' } })).toMatchObject({
    code: 'invalid_input',
  })
  const edited = unwrap(
    await updateUpstream({
      data: {
        ...details,
        id,
        headers: [
          { name: 'x-key', value: null },
          { name: 'X-New', value: 'new' },
        ],
      },
    }),
  )
  expect(edited.headerNames).toEqual(['x-key', 'X-New'])
  const db = getDb()
  const [stored] = await db.select().from(upstream)
  expect(JSON.stringify(stored)).not.toMatch(/secret|discard/)
  expect(await connectionDetails(stored)).toEqual({
    url: address,
    token: secrets.token,
    headers: { 'x-key': 'header-secret', 'X-New': 'new' },
  })
  expect(unwrap(await listUpstreams())).toEqual([edited])
  await db.update(upstream).set({ tokenEnc: 'broken' })
  expect(unwrap(await listUpstreams())[0].tokenUnreadable).toBe(true)
  const cleared = unwrap(await updateUpstream({ data: { ...details, id, token: '', headers: [] } }))
  expect(cleared).toMatchObject({ hasToken: false, tokenUnreadable: false, headerNames: [] })
  expect(unwrap(await setUpstreamEnabled({ data: { id, enabled: false } })).enabled).toBe(false)
  await db.insert(clientSelection).values([
    { clientId: 'one', upstreamIds: [id] },
    { clientId: 'two', upstreamIds: ['keep', id] },
  ])
  expect(unwrap(await deleteUpstream({ data: { id } }))).toBeNull()
  expect((await db.select().from(clientSelection)).map((row) => row.upstreamIds)).toEqual([
    [],
    ['keep'],
  ])
  expect(unwrap(await listUpstreams())).toEqual([])
})

const resource = 'git+ssh://repo/a+b'
const template = 'git+ssh://repo/{+path}'

const uiExtension = 'io.modelcontextprotocol/ui'

type Fake = {
  requests: Request[]
  /** JSON-RPC messages each upstream received, by slug. */
  messages: { slug: string; body: { method?: string; params?: { capabilities?: object } } }[]
  /** Event streams (GET) the bridge opened to each upstream, by slug. */
  streams: Map<string, ReadableStreamDefaultController<Uint8Array>>
}

function fakeUpstreams(fail?: 'list' | 'connect', rich = false): Fake['requests'] & Fake {
  const requests: Request[] = []
  const fake = Object.assign(requests, {
    requests,
    messages: [] as Fake['messages'],
    streams: new Map<string, ReadableStreamDefaultController<Uint8Array>>(),
  })
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
    const hostname = new URL(url).hostname
    if (!hostname.endsWith('.test')) {
      return realFetch(url, init)
    }
    const request = new Request(url, init)
    requests.push(request)
    const slug = hostname.split('.')[0]
    if (fail === 'connect' && slug === 'bb') {
      return new Response(null, { status: 403 })
    }
    if (rich && request.method === 'GET') {
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          fake.streams.set(slug, controller)
        },
        cancel: () => {
          fake.streams.delete(slug)
        },
      })
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    if (request.method !== 'POST') {
      return new Response(null, { status: 405 })
    }
    fake.messages.push({ slug, body: await request.clone().json() })
    const server = new Server(
      { name: slug, version: '1' },
      {
        capabilities: {
          tools: rich ? { listChanged: true } : {},
          ...(slug === 'aa' && { resources: rich ? { subscribe: true, listChanged: true } : {} }),
          prompts: {},
          completions: {},
          ...(rich && { logging: {} }),
          ...(rich && slug === 'aa' && { extensions: { [uiExtension]: {} } }),
        },
        ...(rich && { instructions: `Use ${slug} carefully.` }),
      },
    )
    server.setRequestHandler(ListToolsRequestSchema, ({ params }) => {
      if (fail === 'list' && slug === 'bb' && params?.cursor) {
        throw new Error('sensitive detail')
      }
      if (params?.cursor) {
        const app = {
          name: 'slow',
          inputSchema: { type: 'object' as const },
          _meta: { ui: { resourceUri: 'ui://app/view.html' }, 'ui/resourceUri': 'ui://app/view.html' },
        }
        return {
          tools: [
            { name: 'last', inputSchema: { type: 'object' as const } },
            ...(rich && slug === 'aa' ? [app] : []),
          ],
        }
      }
      return { tools: [{ name: 'search__all', inputSchema: { type: 'object' } }], nextCursor: 'more' }
    })
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
      if (params.name === 'rejected') {
        throw new Error('bad arguments')
      }
      if (params.name === 'timeout') {
        throw new McpError(ErrorCode.RequestTimeout, 'timed out')
      }
      if (params.name === 'problem') {
        return { content: [], isError: true }
      }
      if (params.name === 'slow') {
        const token = extra._meta?.progressToken
        if (token !== undefined) {
          await extra.sendNotification({
            method: 'notifications/progress',
            params: { progressToken: token, progress: 1, total: 2 },
          })
        }
        await extra.sendNotification({
          method: 'notifications/message',
          params: { level: 'info', logger: 'job', data: 'working' },
        })
        return { content: [{ type: 'text', text: `${slug}:slow` }] }
      }
      return {
        content:
          params.name === 'last'
            ? [{ type: 'resource_link', uri: resource, name: 'file' }]
            : [{ type: 'text', text: `${slug}:${params.name}:${String(params.arguments?.q)}` }],
      }
    })
    server.setRequestHandler(ListPromptsRequestSchema, () => ({ prompts: [{ name: 'start' }] }))
    server.setRequestHandler(GetPromptRequestSchema, ({ params }) => ({
      messages: [
        {
          role: 'user',
          content:
            slug === 'aa'
              ? { type: 'resource', resource: { uri: resource, text: 'example' } }
              : { type: 'text', text: `${slug}:${params.name}` },
        },
      ],
    }))
    if (slug === 'aa') {
      server.setRequestHandler(ListResourcesRequestSchema, () => ({
        resources: [{ name: 'file', uri: resource }],
      }))
      server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({
        resourceTemplates: [{ name: 'folder', uriTemplate: template }],
      }))
      server.setRequestHandler(ReadResourceRequestSchema, ({ params }) => ({
        contents: [{ uri: params.uri, text: `${slug}:${params.uri}` }],
      }))
    }
    server.setRequestHandler(CompleteRequestSchema, ({ params: { ref } }) => ({
      completion: { values: [slug, ref.type === 'ref/prompt' ? ref.name : ref.uri] },
    }))
    if (rich && slug === 'aa') {
      server.setRequestHandler(SubscribeRequestSchema, () => ({}))
      server.setRequestHandler(UnsubscribeRequestSchema, () => ({}))
    }
    // Streamed replies carry progress and log messages; read them fully before closing.
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: !rich,
    })
    try {
      await server.connect(transport)
      const response = await transport.handleRequest(request)
      const text = await response.text()
      return new Response(response.status === 202 ? null : text, response)
    } finally {
      await server.close()
    }
  })
  return fake
}

function push(fake: Fake, slug: string, method: string, params: object = {}) {
  const data = JSON.stringify({ jsonrpc: '2.0', method, params })
  fake.streams.get(slug)?.enqueue(new TextEncoder().encode(`event: message\ndata: ${data}\n\n`))
}

async function seedConnection() {
  const db = getDb()
  const identifier = 'https://bridge.test/mcp'
  await db.batch([
    db.delete(oauthClientResource),
    db.delete(oauthResource),
    db.delete(oauthClient),
    db.insert(oauthClient).values({ id: 'c', clientId: 'app', redirectUris: [] }),
    db.insert(oauthResource).values({ id: 'r', identifier, name: 'Bridge' }),
    db
      .insert(oauthClientResource)
      .values({ id: 'conn', clientId: 'app', resourceId: identifier, metadata: {} }),
  ])
}

const sseMessage = z.looseObject({
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
})

/** Parses an SSE response body into its JSON-RPC messages. */
function sseMessages(text: string) {
  return text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => sseMessage.parse(JSON.parse(line.slice(6))))
}

const toolList = z.object({
  tools: z.array(z.looseObject({ name: z.string(), _meta: z.unknown().optional() })),
})

async function seed() {
  await getDb()
    .insert(upstream)
    .values(
      ['aa', 'bb', 'off', 'unselected'].map((slug) => ({
        name: slug,
        slug,
        id: slug,
        url: `https://${slug}.test/mcp`,
        enabled: slug !== 'off',
      })),
    )
}

function post(method: string, params: object = {}, slug?: string, signal?: AbortSignal) {
  return handleMcp(
    new Request('https://bridge.test/mcp' + (slug ? '/' + slug : ''), {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal,
    }),
    slug,
  )
}

async function rpc(method: string, params: object = {}, slug?: string) {
  const response = await post(method, params, slug)
  expect(response.status).toBe(200)
  expect(response.headers.has('mcp-session-id')).toBe(false)
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const reply = sseMessages(await response.text()).find((m) => 'result' in m || 'error' in m)
    return reply ?? {}
  }
  return response.json<{ result?: unknown; error?: unknown }>()
}

const initialize = (capabilities: object = {}) =>
  rpc('initialize', {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    clientInfo: { name: 'test', version: '1' },
    capabilities,
  })

it('serves two in-process MCP servers through the stateless /mcp handler', async () => {
  await seed()
  const requests = fakeUpstreams()
  expect(
    (
      await rpc('initialize', {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        clientInfo: { name: 'test', version: '1' },
        capabilities: {},
      })
    ).result,
  ).toMatchObject({
    serverInfo: { name: 'MCP Bridge' },
    capabilities: { tools: {}, prompts: {}, resources: {}, completions: {} },
  })
  expect((await rpc('tools/list')).result).toMatchObject({
    tools: [
      { name: 'aa__search__all' },
      { name: 'aa__last' },
      { name: 'bb__search__all' },
      { name: 'bb__last' },
    ],
  })
  expect(
    (await rpc('tools/call', { name: 'bb__search__all', arguments: { q: 'a' } })).result,
  ).toMatchObject({ content: [{ text: 'bb:search__all:a' }] })
  expect((await rpc('tools/call', { name: 'unselected__last' })).error).toBeDefined()
  expect((await rpc('tools/call', { name: 'aa__last' })).result).toMatchObject({
    content: [{ name: 'aa__file', uri: 'aa+' + resource }],
  })
  expect((await rpc('prompts/list')).result).toMatchObject({
    prompts: [{ name: 'aa__start' }, { name: 'bb__start' }],
  })
  expect((await rpc('prompts/get', { name: 'bb__start' })).result).toMatchObject({
    messages: [{ content: { text: 'bb:start' } }],
  })
  expect((await rpc('prompts/get', { name: 'aa__start' })).result).toMatchObject({
    messages: [{ content: { resource: { uri: 'aa+' + resource } } }],
  })
  expect((await rpc('resources/list')).result).toMatchObject({
    resources: [{ name: 'aa__file', uri: 'aa+' + resource }],
  })
  expect((await rpc('resources/templates/list')).result).toMatchObject({
    resourceTemplates: [{ name: 'aa__folder', uriTemplate: 'aa+' + template }],
  })
  expect((await rpc('resources/read', { uri: 'aa+' + resource })).result).toMatchObject({
    contents: [{ uri: 'aa+' + resource, text: 'aa:' + resource }],
  })
  const argument = { name: 'query', value: '' }
  expect(
    (await rpc('completion/complete', { argument, ref: { type: 'ref/prompt', name: 'bb__start' } }))
      .result,
  ).toMatchObject({ completion: { values: ['bb', 'start'] } })
  expect(
    (
      await rpc('completion/complete', {
        argument,
        ref: { type: 'ref/resource', uri: 'aa+' + template },
      })
    ).result,
  ).toMatchObject({ completion: { values: ['aa', template] } })
  expect(new Set(requests.map((r) => new URL(r.url).hostname))).toEqual(
    new Set(['aa.test', 'bb.test']),
  )
})

it.each(['list', 'connect'] as const)('keeps healthy names stable on %s failure', async (fail) => {
  await seed()
  fakeUpstreams(fail)
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect((await rpc('tools/list')).result).toMatchObject({
    tools: [{ name: 'aa__search__all' }, { name: 'aa__last' }],
  })
  expect(log).toHaveBeenCalledWith(expect.stringContaining('"slug":"bb"'))
  expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive detail')
})

it('connects only to the server a request is aimed at, even while another one hangs', async () => {
  await seed()
  const fake = fakeUpstreams(undefined, true)
  const upstreamFetch = globalThis.fetch
  vi.stubGlobal('fetch', (url: URL, init: RequestInit) =>
    new URL(url).hostname === 'bb.test' ? new Promise(() => {}) : upstreamFetch(url, init),
  )
  const hosts = () => new Set(fake.requests.splice(0).map((r) => new URL(r.url).hostname))
  const argument = { name: 'query', value: '' }
  for (const [method, params] of [
    ['tools/call', { name: 'aa__search__all' }],
    ['prompts/get', { name: 'aa__start' }],
    ['resources/read', { uri: 'aa+' + resource }],
    ['completion/complete', { argument, ref: { type: 'ref/prompt', name: 'aa__start' } }],
    ['completion/complete', { argument, ref: { type: 'ref/resource', uri: 'aa+' + template } }],
  ] as const) {
    expect((await rpc(method, params)).result).toBeDefined()
  }
  expect(hosts()).toEqual(new Set(['aa.test']))
})

it('contacts no server for pings, notifications or a server that is off', async () => {
  await seed()
  const fake = fakeUpstreams()
  expect((await rpc('ping')).result).toEqual({})
  const response = await handleMcp(
    new Request('https://bridge.test/mcp', {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    }),
  )
  expect(response.status).toBe(202)
  for (const [method, params] of [
    ['tools/call', { name: 'off__last' }],
    ['prompts/get', { name: 'off__start' }],
    ['resources/read', { uri: 'off+x://y' }],
    ['resources/subscribe', { uri: 'off+x://y' }],
  ] as const) {
    expect((await rpc(method, params)).error).toMatchObject({ code: ErrorCode.InvalidParams })
  }
  expect(fake.requests).toHaveLength(0)
})

it('connects to every server a batch names, and to all of them for an unprefixed tool', async () => {
  await seed()
  const fake = fakeUpstreams(undefined, true)
  const hosts = () => new Set(fake.requests.splice(0).map((r) => new URL(r.url).hostname))
  const both = new Set(['aa.test', 'bb.test'])
  const response = await handleMcp(
    new Request('https://bridge.test/mcp', {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      body: JSON.stringify(
        ['aa__search__all', 'bb__search__all'].map((name, id) => ({
          jsonrpc: '2.0', id, method: 'tools/call', params: { name },
        })),
      ),
    }),
  )
  await response.text()
  expect(hosts()).toEqual(both)
  expect((await rpc('tools/call', { name: 'slow' })).result).toBeDefined()
  expect(hosts()).toEqual(both)
})

it('returns a plain 503 before auth when the deployment secret is missing', async () => {
  const previous = bindings.APP_SECRET
  const guard = vi.mocked(verifyMcpRequest).mockClear()
  try {
    bindings.APP_SECRET = ''
    const response = await handleMcp(new Request('https://bridge.test/mcp', { method: 'POST' }))
    expect(response.status).toBe(503)
    expect(response.headers.get('content-type')).toContain('text/plain')
    expect(guard).not.toHaveBeenCalled()
  } finally {
    bindings.APP_SECRET = previous
  }
})

it('passes through single and one-selected names and enforces auth before routing', async () => {
  await seed()
  fakeUpstreams()
  const request = new Request('https://bridge.test/mcp', { method: 'POST' })
  vi.mocked(verifyMcpRequest).mockResolvedValueOnce(new Response(null, { status: 401 }))
  expect((await handleMcp(request, 'missing')).status).toBe(401)
  expect((await handleMcp(request, 'missing')).status).toBe(404)
  expect((await handleMcp(request, 'off')).status).toBe(404)
  for (const method of ['GET', 'DELETE']) {
    expect((await handleMcp(new Request(request.url, { method }))).status).toBe(405)
  }
  expect(
    (await rpc('tools/call', { name: 'search__all', arguments: { q: 1 } }, 'aa')).result,
  ).toMatchObject({ content: [{ text: 'aa:search__all:1' }] })
  vi.mocked(verifyMcpRequest).mockResolvedValueOnce({
    clientId: 'app',
    connectionId: 'conn',
    target: { kind: 'unified', upstreamIds: ['aa'] },
  })
  expect((await rpc('resources/list')).result).toMatchObject({
    resources: [{ name: 'file', uri: resource }],
  })
})

it('keeps the prefix for lists and calls when one of two selected servers is off', async () => {
  await seed()
  const fake = fakeUpstreams()
  vi.mocked(verifyMcpRequest).mockResolvedValue({
    clientId: 'app', connectionId: 'conn', target: { kind: 'unified', upstreamIds: ['aa', 'off'] },
  })
  expect((await rpc('tools/list')).result).toMatchObject({
    tools: [{ name: 'aa__search__all' }, { name: 'aa__last' }],
  })
  expect((await rpc('resources/list')).result).toMatchObject({
    resources: [{ name: 'aa__file', uri: 'aa+' + resource }],
  })
  expect((await rpc('tools/call', { name: 'aa__search__all', arguments: { q: 1 } })).result)
    .toMatchObject({ content: [{ text: 'aa:search__all:1' }] })
  expect((await rpc('tools/call', { name: 'off__last' })).error).toBeDefined()
  expect(fake.every((request) => request.url === address)).toBe(true)
  expect(await records()).toMatchObject([
    { upstreamId: 'aa', tool: 'search__all', outcome: 'ok' },
    { upstreamId: 'off', tool: 'last', outcome: 'failed' },
  ])
})

it('logs app calls and protocol errors without logging lists, prompts or reads', async () => {
  await seed()
  fakeUpstreams()
  await getDb().insert(callSettings).values({ id: 1, record: true, details: true, days: 30 })
  await rpc('tools/list')
  await rpc('prompts/get', { name: 'aa__start' })
  await rpc('resources/read', { uri: 'aa+' + resource })
  await rpc('tools/call', { name: 'search__all', arguments: { q: 'query' } }, 'aa')
  await rpc('tools/call', { name: 'bb__problem' })
  await rpc('tools/call', { name: 'aa__rejected' })
  await rpc('tools/call', { name: 'unselected__last' })
  await rpc('tools/call', { name: 'bb__timeout' })
  const rows = await records()
  expect(rows).toMatchObject([
    { clientId: 'app', upstreamId: 'aa', serverName: 'aa', tool: 'search__all', outcome: 'ok' },
    { upstreamId: 'bb', tool: 'problem', outcome: 'error' },
    { upstreamId: 'aa', tool: 'rejected', outcome: 'error' },
    { upstreamId: null, serverName: null, tool: 'unselected__last', outcome: 'failed' },
    { upstreamId: 'bb', tool: 'timeout', outcome: 'failed' },
  ])
  expect(await readDetails(rows[0])).toMatchObject({
    input: { text: '{"q":"query"}' },
    output: { text: expect.stringContaining('aa:search__all:query') },
  })
  expect((await readDetails(rows[2])).output?.text).toBe('bad arguments')
})

it('logs the intended server on partial and total connection failure', async () => {
  await seed()
  fakeUpstreams('connect')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect((await rpc('tools/call', { name: 'bb__last' })).error).toBeDefined()
  expect((await rpc('tools/call', { name: 'search__all' }, 'bb')).error).toBeDefined()
  expect((await post('tools/call', { name: 'last' }, 'missing')).status).toBe(404)
  expect(await records()).toMatchObject([
    { upstreamId: 'bb', tool: 'last', outcome: 'failed' },
    { upstreamId: 'bb', tool: 'search__all', outcome: 'failed' },
    { upstreamId: null, tool: 'last', outcome: 'failed' },
  ])
})

it.each(['stream', 'signal'])('records a single cancellation on %s disconnect', async (mode) => {
  await seed()
  fakeUpstreams()
  const upstreamFetch = globalThis.fetch
  let release: (() => void) | undefined
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    if (String(init.body).includes('tools/call')) {
      await new Promise<void>((resolve) => { release = resolve })
    }
    return upstreamFetch(url, init)
  })
  const controller = new AbortController()
  const response = await post('tools/call', { name: 'aa__last' }, undefined, controller.signal)
  await vi.waitFor(() => expect(release).toBeDefined())
  if (mode === 'signal') {
    controller.abort()
  } else {
    await response.body?.cancel()
  }
  release?.()
  expect(await records()).toMatchObject([{ upstreamId: 'aa', tool: 'last', outcome: 'canceled' }])
  await response.body?.cancel()
})

it('tests saved credentials with overrides and persists counts without changing credentials', async () => {
  const { id } = unwrap(await createUpstream({ data: { ...details, ...secrets } }))
  const requests = fakeUpstreams()
  const result = unwrap(
    await testUpstream({
      data: {
        id,
        url: address,
        token: 'test-only',
        headers: [{ name: 'X-Key', value: null }],
      },
    }),
  )
  const counts = { tools: 2, prompts: 1, resources: 1 }
  expect(result).toEqual({ ok: true, counts, serverName: 'aa' })
  for (const { headers } of requests) {
    expect(headers.get('Authorization')).toBe('Bearer test-only')
    expect(headers.get('X-Key')).toBe('header-secret')
    expect(headers.has('X-Drop')).toBe(false)
  }
  expect(unwrap(await listUpstreams())[0]).toMatchObject({ status: 'ok', counts })
  requests.length = 0
  expect(unwrap(await testUpstream({ data: { id } }))).toMatchObject({ ok: true, counts })
  expect(requests[0].headers.get('Authorization')).toBe('Bearer token-secret')
})

it('skips unreadable credentials without making an unauthenticated request', async () => {
  await seed()
  await getDb().update(upstream).set({ tokenEnc: 'bad ciphertext' }).where(eq(upstream.slug, 'bb'))
  const requests = fakeUpstreams()
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect((await rpc('tools/list')).result).toMatchObject({
    tools: [{ name: 'aa__search__all' }, { name: 'aa__last' }],
  })
  expect(requests.every((request) => request.url === address)).toBe(true)
  expect(log).toHaveBeenCalledWith(expect.stringContaining('unreadable_credentials'))
})

it('skips signed-out servers and keeps serving their peers', async () => {
  await seed()
  await getDb().update(upstream).set({ authType: 'oauth' }).where(eq(upstream.slug, 'bb'))
  const requests = fakeUpstreams()
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect((await rpc('tools/list')).result).toMatchObject({
    tools: [{ name: 'aa__search__all' }, { name: 'aa__last' }],
  })
  expect(log).toHaveBeenCalledWith(expect.stringContaining('"reason":"signed_out"'))
  expect(unwrap(await testUpstream({ data: { id: 'bb' } }))).toEqual({
    ok: false,
    reason: 'signed_out',
  })
  expect(requests.every((request) => request.url === address)).toBe(true)
})

it('reports unreachable for a connected server without a usable token and serves its peers', async () => {
  await seed()
  await getDb().update(upstream).set({ authType: 'oauth' }).where(eq(upstream.id, 'bb'))
  await getDb().insert(upstreamOAuth).values({
    upstreamId: 'bb',
    status: 'connected',
    tokensEnc: await encrypt(JSON.stringify({ access_token: 'expired', token_type: 'Bearer' })),
    expiresAt: Date.now() - 1,
  })
  const requests = fakeUpstreams()
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect((await rpc('tools/list')).result).toMatchObject({
    tools: [{ name: 'aa__search__all' }, { name: 'aa__last' }],
  })
  expect(log).toHaveBeenCalledWith(expect.stringContaining('"reason":"unreachable"'))
  expect(unwrap(await testUpstream({ data: { id: 'bb' } }))).toEqual({
    ok: false,
    reason: 'unreachable',
  })
  expect(requests.every((request) => request.url === address)).toBe(true)
})

it('blocks testing and saving a different address with any retained credentials', async () => {
  const saved = unwrap(await createUpstream({ data: { ...details, ...secrets } }))
  const requests = fakeUpstreams()
  const changed = { ...details, id: saved.id, url: address + '/other' }
  for (const data of [
    { ...changed, headers: [] },
    { ...changed, token: 'new' },
    { ...changed, token: '', headers: [{ name: 'X-Key', value: null }] },
    { ...changed, authType: 'oauth' as const, url: 'https://other.test/mcp' },
  ]) {
    const error = { ok: false, code: 'credentials_needed' }
    expect(await testUpstream({ data })).toEqual(error)
    expect(await updateUpstream({ data })).toEqual(error)
  }
  expect(requests).toHaveLength(0)
  expect(unwrap(await listUpstreams())).toEqual([saved])
})

it('reuses credentials at equivalent URLs and accepts replacements or removal elsewhere', async () => {
  const { id } = unwrap(await createUpstream({ data: { ...details, ...secrets } }))
  const requests = fakeUpstreams()
  const same = { ...details, id, url: 'https://AA.test:443/mcp' }
  expect(unwrap(await updateUpstream({ data: same })).hasToken).toBe(true)
  expect(unwrap(await testUpstream({ data: { id, url: address } })).ok).toBe(true)
  expect(requests[0].headers.get('Authorization')).toBe('Bearer token-secret')
  expect(requests[0].headers.get('X-Key')).toBe('header-secret')

  for (const { url, token, headers } of [
    { url: 'https://other.test/mcp', token: 'fresh', headers: [{ name: 'X-Key', value: 'fresh-key' }] },
    { url: 'https://public.test/mcp', token: '', headers: [] },
  ]) {
    const data = { ...details, id, url, token, headers }
    requests.length = 0
    expect(unwrap(await testUpstream({ data })).ok).toBe(true)
    expect(unwrap(await updateUpstream({ data })).url).toBe(url)
    expect(unwrap(await testUpstream({ data: { id } })).ok).toBe(true)
    for (const request of requests) {
      expect(request.url).toBe(url)
      expect(request.headers.get('Authorization')).toBe(token ? 'Bearer fresh' : null)
      expect(request.headers.get('X-Key')).toBe(headers[0]?.value ?? null)
      expect(request.headers.has('X-Drop')).toBe(false)
    }
  }
})

it('uses a saved sign-in for MCP and form tests only at the original URL', async () => {
  const { id } = unwrap(await createUpstream({ data: { ...details, authType: 'oauth' } }))
  const tokensEnc = await encrypt(JSON.stringify({ access_token: 'access-secret', token_type: 'bearer' }))
  await getDb()
    .insert(upstreamOAuth)
    .values({ upstreamId: id, status: 'connected', tokensEnc })
    .onConflictDoUpdate({
      target: upstreamOAuth.upstreamId,
      set: { status: 'connected', tokensEnc },
    })
  const requests = fakeUpstreams()
  expect(unwrap(await testUpstream({ data: { id, url: 'https://other.test/mcp' } }))).toEqual({
    ok: false,
    reason: 'signed_out',
  })
  expect(requests).toHaveLength(0)
  expect(unwrap(await testUpstream({ data: { id, url: address } }))).toMatchObject({ ok: true })
  expect((await rpc('tools/list', {}, 'alpha')).result).toMatchObject({
    tools: [{ name: 'search__all' }, { name: 'last' }],
  })
  for (const request of requests) {
    expect(request.headers.get('Authorization')).toBe('Bearer access-secret')
  }
})

it('merges capabilities, extensions and instructions, and passes client extensions upstream', async () => {
  await seed()
  await seedConnection()
  const fake = fakeUpstreams(undefined, true)
  const ui = { mimeTypes: ['text/html;profile=mcp-app'] }
  const { result } = await initialize({ extensions: { [uiExtension]: ui } })
  expect(result).toMatchObject({
    capabilities: {
      tools: { listChanged: true },
      resources: { listChanged: true, subscribe: true },
      logging: {},
      extensions: { [uiExtension]: {} },
    },
  })
  const { instructions } = z.object({ instructions: z.string() }).parse(result)
  expect(instructions).toContain('aa__search')
  expect(instructions).toContain('## aa\n\nUse aa carefully.')
  expect(instructions).toContain('## bb\n\nUse bb carefully.')
  const upstreamInit = fake.messages.filter((m) => m.body.method === 'initialize')
  expect(upstreamInit).toHaveLength(2)
  for (const { body } of upstreamInit) {
    expect(body.params?.capabilities).toEqual({ extensions: { [uiExtension]: ui } })
  }
  const [row] = await getDb()
    .select({ metadata: oauthClientResource.metadata })
    .from(oauthClientResource)
    .where(eq(oauthClientResource.id, 'conn'))
  expect(row.metadata).toMatchObject({ clientExtensions: { [uiExtension]: ui } })

  // Later stateless requests reuse what the client declared at initialize.
  fake.messages.length = 0
  vi.mocked(verifyMcpRequest).mockResolvedValueOnce({
    clientId: 'app',
    connectionId: 'conn',
    clientExtensions: { [uiExtension]: ui },
    target: { kind: 'unified', upstreamIds: ['aa', 'bb'] },
  })
  const { tools } = toolList.parse((await rpc('tools/list')).result)
  expect(tools.find((tool) => tool.name === 'aa__slow')?._meta).toEqual({
    ui: { resourceUri: 'aa+ui://app/view.html' },
    'ui/resourceUri': 'aa+ui://app/view.html',
  })
  expect(fake.messages.find((m) => m.body.method === 'initialize')?.body.params?.capabilities).toEqual(
    { extensions: { [uiExtension]: ui } },
  )
})

it('passes instructions through unchanged on a direct entry', async () => {
  await seed()
  fakeUpstreams(undefined, true)
  const { result } = await rpc(
    'initialize',
    { protocolVersion: LATEST_PROTOCOL_VERSION, clientInfo: { name: 't', version: '1' }, capabilities: {} },
    'aa',
  )
  expect(result).toMatchObject({ instructions: 'Use aa carefully.' })
  const { tools } = toolList.parse((await rpc('tools/list', {}, 'aa')).result)
  expect(tools[2]._meta).toMatchObject({ ui: { resourceUri: 'ui://app/view.html' } })
})

it('streams progress and log messages during a tool call and accepts an app tool by its own name', async () => {
  await seed()
  fakeUpstreams(undefined, true)
  const response = await post('tools/call', { name: 'aa__slow', _meta: { progressToken: 'p1' } })
  expect(response.headers.get('content-type')).toContain('text/event-stream')
  const messages = sseMessages(await response.text())
  expect(messages).toEqual([
    expect.objectContaining({
      method: 'notifications/progress',
      params: expect.objectContaining({ progressToken: 'p1', progress: 1, total: 2 }),
    }),
    expect.objectContaining({
      method: 'notifications/message',
      params: { level: 'info', logger: 'aa/job', data: 'working' },
    }),
    expect.objectContaining({ result: { content: [{ type: 'text', text: 'aa:slow' }] } }),
  ])
  // MCP Apps call tools by the upstream's name; that works when only one server has it.
  expect((await rpc('tools/call', { name: 'slow' })).result).toMatchObject({
    content: [{ text: 'aa:slow' }],
  })
  expect((await rpc('tools/call', { name: 'last' })).error).toBeDefined()
  expect(await records()).toMatchObject([
    { upstreamId: 'aa', tool: 'slow', outcome: 'ok' },
    { upstreamId: 'aa', tool: 'slow', outcome: 'ok' },
    { upstreamId: null, tool: 'last', outcome: 'failed' },
  ])
})

it('relays list changes and subscribed resource updates on the event stream', async () => {
  await seed()
  await seedConnection()
  const fake = fakeUpstreams(undefined, true)
  expect((await rpc('resources/subscribe', { uri: 'aa+' + resource })).result).toEqual({})
  expect((await rpc('resources/subscribe', { uri: 'bb+nothing' })).error).toBeDefined()
  expect(await loadSubscriptions('conn')).toEqual(['aa+' + resource])

  const response = await handleMcp(
    new Request('https://bridge.test/mcp', { headers: { accept: 'text/event-stream' } }),
  )
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('text/event-stream')
  const subscribe = fake.messages.find((m) => m.body.method === 'resources/subscribe')
  expect(subscribe).toMatchObject({ slug: 'aa', body: { params: { uri: resource } } })

  await vi.waitFor(() => expect(fake.streams.has('aa')).toBe(true))
  push(fake, 'aa', 'notifications/tools/list_changed')
  push(fake, 'bb', 'notifications/prompts/list_changed')
  push(fake, 'aa', 'notifications/resources/updated', { uri: resource })

  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let text = ''
  await vi.waitFor(async () => {
    const { value } = await reader.read()
    text += decoder.decode(value)
    expect(text).toContain('notifications/resources/updated')
  })
  const events = sseMessages(text)
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ method: 'notifications/tools/list_changed' }),
      expect.objectContaining({ method: 'notifications/prompts/list_changed' }),
      expect.objectContaining({
        method: 'notifications/resources/updated',
        params: { uri: 'aa+' + resource },
      }),
    ]),
  )
  // Closing the client's stream closes the bridge's upstream streams too.
  await reader.cancel()
  const upstreamStreams = fake.requests.filter((request) => request.method === 'GET')
  expect(upstreamStreams.length).toBeGreaterThanOrEqual(2)
  await vi.waitFor(() => expect(upstreamStreams.every((r) => r.signal.aborted)).toBe(true))

  expect((await rpc('resources/unsubscribe', { uri: 'aa+' + resource })).result).toEqual({})
  expect(await loadSubscriptions('conn')).toEqual([])
})

it('hides and blocks upstream-disabled and app-disabled items across MCP methods', async () => {
  await seed()
  const fake = fakeUpstreams(undefined, true)
  const db = getDb()

  // Toggle upstream-level items atomically (including concurrent flips on the same kind).
  await Promise.all([
    setUpstreamItemsEnabled({ data: { id: 'aa', kind: 'tools', items: ['last'], enabled: false } }),
    setUpstreamItemsEnabled({ data: { id: 'aa', kind: 'tools', items: ['slow'], enabled: false } }),
  ])
  await setUpstreamItemsEnabled({
    data: { id: 'aa', kind: 'prompts', items: ['start'], enabled: false },
  })
  await setUpstreamItemsEnabled({
    data: { id: 'aa', kind: 'resources', items: [resource], enabled: false },
  })
  await setUpstreamItemsEnabled({
    data: { id: 'aa', kind: 'templates', items: [template], enabled: false },
  })

  const [aa] = await db.select().from(upstream).where(eq(upstream.id, 'aa'))
  expect(aa.disabledItems).toEqual({
    tools: ['last', 'slow'],
    prompts: ['start'],
    resources: [resource],
    templates: [template],
  })

  // App disables bb__last too. Even though aa's tools aren't in appDisabled, upstream-off stays off.
  vi.mocked(verifyMcpRequest).mockImplementation(async (_, target) => ({
    clientId: 'app',
    connectionId: 'conn',
    appDisabledItems: { bb: { tools: ['last'] } },
    target:
      target.kind === 'single'
        ? target
        : { kind: 'unified', upstreamIds: ['aa', 'bb'] },
  }))

  expect((await rpc('tools/list')).result).toEqual({
    tools: [
      expect.objectContaining({ name: 'aa__search__all' }),
      expect.objectContaining({ name: 'bb__search__all' }),
    ],
  })
  // Disabled tools cannot be called prefixed, unprefixed, or on direct /mcp/{slug}.
  expect((await rpc('tools/call', { name: 'aa__last' })).error).toBeDefined()
  expect((await rpc('tools/call', { name: 'aa__slow' })).error).toBeDefined()
  expect((await rpc('tools/call', { name: 'slow' })).error).toBeDefined()
  expect((await rpc('tools/call', { name: 'bb__last' })).error).toBeDefined()
  expect((await rpc('tools/call', { name: 'last' }, 'aa')).error).toBeDefined()
  // Enabled tool still works.
  expect(
    (await rpc('tools/call', { name: 'bb__search__all', arguments: { q: 'ok' } })).result,
  ).toMatchObject({ content: [{ text: 'bb:search__all:ok' }] })

  // Prompts, resources, templates and completions respect disabled lists.
  expect((await rpc('prompts/list')).result).toEqual({
    prompts: [expect.objectContaining({ name: 'bb__start' })],
  })
  expect((await rpc('prompts/get', { name: 'aa__start' })).error).toBeDefined()
  expect((await rpc('resources/list')).result).toEqual({ resources: [] })
  expect((await rpc('resources/templates/list')).result).toEqual({ resourceTemplates: [] })
  expect((await rpc('resources/read', { uri: 'aa+' + resource })).error).toBeDefined()
  expect((await rpc('resources/read', { uri: 'aa+git+ssh://repo/secret.txt' })).error).toBeDefined()
  expect((await rpc('resources/subscribe', { uri: 'aa+' + resource })).error).toBeDefined()
  const argument = { name: 'query', value: '' }
  expect(
    (await rpc('completion/complete', { argument, ref: { type: 'ref/prompt', name: 'aa__start' } }))
      .error,
  ).toBeDefined()
  expect(
    (
      await rpc('completion/complete', {
        argument,
        ref: { type: 'ref/resource', uri: 'aa+' + template },
      })
    ).error,
  ).toBeDefined()

  // Re-enable template and concrete resource? No — test that concrete enabled resource stays readable
  // even while the broader template is disabled.
  await setUpstreamItemsEnabled({
    data: { id: 'aa', kind: 'resources', items: [resource], enabled: true },
  })
  expect((await rpc('resources/read', { uri: 'aa+' + resource })).result).toMatchObject({
    contents: [{ uri: 'aa+' + resource }],
  })
  expect((await rpc('resources/read', { uri: 'aa+git+ssh://repo/other.txt' })).error).toBeDefined()

  // Re-enabling tools on upstream makes them visible again.
  await setUpstreamItemsEnabled({
    data: { id: 'aa', kind: 'tools', items: ['last', 'slow'], enabled: true },
  })
  expect((await rpc('tools/list')).result).toEqual({
    tools: [
      expect.objectContaining({ name: 'aa__search__all' }),
      expect.objectContaining({ name: 'aa__last' }),
      expect.objectContaining({ name: 'aa__slow' }),
      expect.objectContaining({ name: 'bb__search__all' }),
    ],
  })
  expect(fake.requests.length).toBeGreaterThan(0)
})
