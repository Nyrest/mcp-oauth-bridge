import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, expect, it, vi } from 'vitest'
import { checkConnection, connectUpstream, failureReason, tools } from './upstream-client'

const connection = {
  url: 'https://legacy.test/sse',
  token: 'test-token',
  headers: { 'X-Key': 'test-key' },
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each(['token', 'oauth'])('uses %s credentials on both legacy SSE channels', async (authType) => {
  const renew = authType === 'oauth' ? vi.fn(async () => 'new-token') : undefined
  const encoder = new TextEncoder()
  let stream: ReadableStreamDefaultController<Uint8Array>
  const requests: Request[] = []
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
    const request = new Request(url, init)
    requests.push(request)
    if (request.method === 'GET') {
      if (renew && request.headers.get('Authorization') === 'Bearer test-token') {
        return new Response(null, { status: 401 })
      }
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller
            stream.enqueue(encoder.encode('event: endpoint\ndata: /messages\n\n'))
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }
    if (request.url === connection.url) {
      return new Response(null, { status: 405 })
    }
    const message = await request.json<{ id: number; method: string }>()
    if (message.method === 'initialize') {
      const result = {
        capabilities: {},
        protocolVersion: LATEST_PROTOCOL_VERSION,
        serverInfo: { name: 'legacy', version: '1' },
      }
      const data = JSON.stringify({ jsonrpc: '2.0', id: message.id, result })
      stream.enqueue(encoder.encode(`event: message\ndata: ${data}\n\n`))
    }
    return new Response(null, { status: 202 })
  })
  expect(await checkConnection({ ...connection, renew })).toEqual({
    ok: true,
    counts: { tools: 0, prompts: 0, resources: 0 },
    serverName: 'legacy',
  })
  expect(requests.map((request) => request.method)).toEqual(
    renew ? ['POST', 'GET', 'GET', 'POST', 'POST'] : ['POST', 'GET', 'POST', 'POST'],
  )
  if (renew) {
    expect(renew).toHaveBeenCalledExactlyOnceWith('test-token')
  }
  for (const [index, request] of requests.entries()) {
    expect(request.headers.get('Authorization')).toBe(
      renew && index >= 2 ? 'Bearer new-token' : 'Bearer test-token',
    )
    expect(request.headers.get('X-Key')).toBe('test-key')
    expect(request.signal.aborted).toBe(true)
  }
})

it('renews on initialize, event GET and mid-session POST, replaying each request once', async () => {
  const requests: Request[] = []
  const renew = vi.fn(async (rejected: string) => rejected + '-new')
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    const request = new Request(url, init)
    requests.push(request)
    if ([1, 4, 6].includes(requests.length)) {
      return new Response('Private response', { status: 401 })
    }
    if (request.method === 'GET') {
      return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
    }
    const message = await request.clone().json<{ id: number; method: string }>()
    if (message.method === 'notifications/initialized') {
      return new Response(null, { status: 202 })
    }
    const result = message.method === 'initialize'
      ? {
          capabilities: { tools: {} },
          protocolVersion: LATEST_PROTOCOL_VERSION,
          serverInfo: { name: 'upstream', version: '1' },
        }
      : { tools: [] }
    return Response.json({ jsonrpc: '2.0', id: message.id, result })
  })
  const client = await connectUpstream({
    ...connection,
    headers: { ...connection.headers, authorization: 'custom' },
    renew,
  })
  try {
    await vi.waitFor(() => expect(requests).toHaveLength(5))
    expect(await tools(client)).toEqual([])
    expect(renew.mock.calls).toEqual([['test-token'], ['test-token-new'], ['test-token-new-new']])
    expect(requests.map((request) => request.headers.get('authorization'))).toEqual(
      [0, 1, 1, 1, 2, 2, 3].map((n) => 'Bearer test-token' + '-new'.repeat(n)),
    )
    for (const i of [0, 3, 5]) {
      expect(requests[i].method).toBe(i === 3 ? 'GET' : 'POST')
      expect(requests[i + 1].method).toBe(requests[i].method)
      expect(requests[i + 1].headers.get('X-Key')).toBe('test-key')
      expect(await requests[i + 1].text()).toBe(await requests[i].text())
    }
  } finally {
    await client.close()
  }
})

it.each([null, 'new-token'])('stops after one renewal when still signed out (%s)', async (token) => {
  const renew = vi.fn(async () => token)
  const send = vi.fn(async () => new Response('Private response', { status: 401 }))
  vi.stubGlobal('fetch', send)
  expect(await checkConnection({ ...connection, renew })).toEqual({ ok: false, reason: 'signed_out' })
  expect(renew).toHaveBeenCalledExactlyOnceWith('test-token')
  expect(send).toHaveBeenCalledTimes(token ? 2 : 1)
})

it('reports a rejected replacement on a legacy GET without reconnecting', async () => {
  const renew = vi.fn(async () => 'new-token')
  const onStreamSignedOut = vi.fn()
  const send = vi.fn(async (_url: URL, init: RequestInit) => {
    return new Response(null, { status: init.method === 'POST' ? 405 : 401 })
  })
  vi.stubGlobal('fetch', send)
  const attempt = connectUpstream({ ...connection, renew }, undefined, onStreamSignedOut)
  await expect(attempt.catch(failureReason)).resolves.toBe('signed_out')
  expect(renew).toHaveBeenCalledExactlyOnceWith('test-token')
  expect(onStreamSignedOut).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledTimes(3)
})

it.each([
  [401, 'unauthorized'],
  [403, 'unauthorized'],
  [404, 'not_mcp'],
  [504, 'timeout'],
] as const)('maps HTTP %s to %s', async (status, reason) => {
  vi.stubGlobal('fetch', async () => new Response(null, { status }))
  expect(await checkConnection(connection)).toEqual({ ok: false, reason })
})

it('classifies network and unexpected errors', async () => {
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('fetch failed')
  })
  expect(await checkConnection(connection)).toEqual({ ok: false, reason: 'unreachable' })
  expect(failureReason(new Error('unexpected'))).toBe('unknown')
})

it('shares the 15-second deadline across credentials, HTTP and SSE', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      return new Response(null, { status: 405 })
    }
    return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
  })
  const pending = new Promise<typeof connection>((resolve) => {
    setTimeout(() => resolve(connection), 10_000)
  })
  const result = checkConnection(pending)
  await vi.advanceTimersByTimeAsync(15_000)
  expect(await result).toEqual({ ok: false, reason: 'timeout' })
})
