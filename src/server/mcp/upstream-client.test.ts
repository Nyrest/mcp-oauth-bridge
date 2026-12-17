import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, expect, it, vi } from 'vitest'
import { checkConnection, failureReason } from './upstream-client'

const connection = {
  url: 'https://legacy.test/sse',
  token: 'test-token',
  headers: { 'X-Key': 'test-key' },
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('falls back to legacy SSE, sends credentials on both channels and closes the stream', async () => {
  const encoder = new TextEncoder()
  let stream: ReadableStreamDefaultController<Uint8Array>
  const requests: Request[] = []
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
    const request = new Request(url, init)
    requests.push(request)
    if (request.method === 'GET') {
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
  expect(await checkConnection(connection)).toEqual({
    ok: true,
    counts: { tools: 0, prompts: 0, resources: 0 },
    serverName: 'legacy',
  })
  expect(requests.map((request) => request.method)).toEqual(['POST', 'GET', 'POST', 'POST'])
  for (const request of requests) {
    expect(request.headers.get('Authorization')).toBe('Bearer test-token')
    expect(request.headers.get('X-Key')).toBe('test-key')
    expect(request.signal.aborted).toBe(true)
  }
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

it('stops waiting for an SSE endpoint after 15 seconds', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      return new Response(null, { status: 405 })
    }
    return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
  })
  const result = checkConnection(connection)
  await vi.advanceTimersByTimeAsync(15_000)
  expect(await result).toEqual({ ok: false, reason: 'timeout' })
})
