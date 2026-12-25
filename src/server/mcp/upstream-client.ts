import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport, SseError } from '@modelcontextprotocol/sdk/client/sse.js'
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { ErrorCode, ListToolsResultSchema, McpError } from '@modelcontextprotocol/sdk/types.js'
import type { ClientCapabilities } from '@modelcontextprotocol/sdk/types.js'
import { ZodError } from 'zod'
import type { TestResult } from '../types'

type Connection = {
  url: string
  token: string
  headers: Record<string, string>
  renew?: (rejected: string) => Promise<string | null>
}
export type ConnectionInput = Connection | Promise<Connection | 'signed_out' | null>
type StreamFailure = (reason: 'signed_out' | 'unreachable') => void
type Failure = Extract<TestResult, { ok: false }>['reason']

class SignedOutError extends Error {}
export class OAuthUnavailableError extends Error {}
export class UnreadableCredentialsError extends Error {}

export const implementation = { name: 'MCP Bridge', version: '1.0.0' }
export const operation = { timeout: 15_000 }
// Tool calls can run long; progress from the upstream keeps them alive up to the total cap.
export const longOperation = {
  timeout: 60_000,
  resetTimeoutOnProgress: true,
  maxTotalTimeout: 10 * 60_000,
}

export function failureReason(error: unknown): Failure {
  if (error instanceof SignedOutError) {
    return 'signed_out'
  }
  if (error instanceof OAuthUnavailableError) {
    return 'unreachable'
  }
  if (error instanceof UnreadableCredentialsError) {
    return 'unauthorized'
  }
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) {
    return 'timeout'
  }
  if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
    return 'timeout'
  }
  if (error instanceof StreamableHTTPError || error instanceof SseError) {
    if (error.code === 401 || error.code === 403) {
      return 'unauthorized'
    }
    if (error.code === 408 || error.code === 504) {
      return 'timeout'
    }
    if (!error.code || error.code >= 500) {
      return 'unreachable'
    }
    return 'not_mcp'
  }
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return 'not_mcp'
  }
  if (error instanceof TypeError) {
    return 'unreachable'
  }
  return 'unknown'
}

// Both SDK transports send JSON strings (or no body), so the same request
// can be replayed once. Keep the new token for later messages and GET streams.
function oauthFetch(
  token: string,
  renew: NonNullable<Connection['renew']>,
  onStreamFailure?: StreamFailure,
): FetchLike {
  return async (url, init) => {
    const send = (accessToken: string) => {
      const headers = new Headers(init?.headers)
      headers.set('Authorization', `Bearer ${accessToken}`)
      return fetch(url, { ...init, headers })
    }
    const sentToken = token
    const response = await send(sentToken)
    if (response.status !== 401) {
      return response
    }
    await response.body?.cancel()
    let replacement: string | null
    try {
      replacement = await renew(sentToken)
    } catch (error) {
      if (init?.method !== 'POST' && error instanceof OAuthUnavailableError) {
        onStreamFailure?.('unreachable')
        return new Response(null, { status: 503 })
      }
      throw error
    }
    if (replacement) {
      token = replacement
      const retry = await send(replacement)
      if (retry.status !== 401) {
        return retry
      }
      await retry.body?.cancel()
    }
    // EventSource needs an HTTP status to distinguish a failed sign-in from
    // a transient disconnect. It discards the cause of a rejected fetch.
    if (init?.method !== 'POST') {
      onStreamFailure?.('signed_out')
      return new Response(null, { status: 401 })
    }
    throw new SignedOutError()
  }
}

// The SDK parses JSON messages in memory. Bound the aggregate bytes across pages,
// including chunked responses and SSE, before handing streams to the SDK.
function boundedFetch(send: FetchLike): FetchLike {
  let remaining = 8 * 1024 * 1024
  return async (url, init) => {
    const response = await send(url, init)
    if (init?.method === 'POST' && (response.status === 401 || response.status === 403)) {
      await response.body?.cancel()
      throw new StreamableHTTPError(response.status, 'Unauthorized')
    }
    if (!response.body) {
      return response
    }
    const reader = response.body.getReader()
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const chunk = await reader.read()
        if (chunk.done) {
          controller.close()
          return
        }
        const bytes: unknown = chunk.value
        if (!ArrayBuffer.isView(bytes)) {
          throw new TypeError('Expected a byte stream')
        }
        remaining -= bytes.byteLength
        if (remaining < 0) {
          await reader.cancel()
          throw new Error('Upstream response limit exceeded')
        }
        controller.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
      },
      cancel: (reason) => reader.cancel(reason),
    })
    return new Response(body, { status: response.status, headers: response.headers })
  }
}

/** Extensions the downstream client declared (e.g. MCP Apps), passed on so upstreams can offer them. */
export type ClientExtensions = NonNullable<ClientCapabilities['extensions']>

export async function connectUpstream(
  input: ConnectionInput,
  extensions?: ClientExtensions,
  onStreamFailure?: StreamFailure,
  signal?: AbortSignal,
) {
  // One deadline for credentials, initialization and any SSE fallback. A late
  // renewal can still finish in the object, without opening a late connection.
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  const deadline = new Promise<never>((_, reject) => {
    if (signal) {
      signal.throwIfAborted()
      abort = () => reject(new DOMException('Disconnected', 'AbortError'))
      signal.addEventListener('abort', abort, { once: true })
    }
    timer = setTimeout(
      () => reject(new DOMException('Timed out', 'TimeoutError')),
      operation.timeout,
    )
  })
  try {
    const connection = await Promise.race([input, deadline])
    signal?.throwIfAborted()
    if (connection === 'signed_out') {
      throw new SignedOutError()
    }
    if (!connection) {
      throw new UnreadableCredentialsError()
    }
    return await initialize(connection, deadline, extensions, onStreamFailure)
  } finally {
    clearTimeout(timer)
    if (abort) {
      signal?.removeEventListener('abort', abort)
    }
  }
}

async function initialize(
  connection: Connection,
  deadline: Promise<never>,
  extensions?: ClientExtensions,
  onStreamFailure?: StreamFailure,
) {
  const url = new URL(connection.url)
  const headers = new Headers(connection.headers)
  if (connection.token && !connection.renew) {
    headers.set('Authorization', `Bearer ${connection.token}`)
  }
  const send = connection.renew
    ? oauthFetch(connection.token, connection.renew, onStreamFailure)
    : fetch
  const options = { requestInit: { headers }, fetch: boundedFetch(send) }

  async function open(transport: StreamableHTTPClientTransport | SSEClientTransport) {
    const client = new Client(implementation, {
      capabilities: extensions ? { extensions } : {},
    })
    try {
      await Promise.race([client.connect(transport, operation), deadline])
      return client
    } catch (error) {
      await client.close()
      if (connection.renew && error instanceof SseError && error.code === 401) {
        throw new SignedOutError()
      }
      throw error
    }
  }
  try {
    return await open(new StreamableHTTPClientTransport(url, options))
  } catch (error) {
    const reason = failureReason(error)
    if (reason === 'timeout' || reason === 'signed_out' || error instanceof OAuthUnavailableError) {
      throw error
    }
    try {
      return await open(new SSEClientTransport(url, options))
    } catch (fallbackError) {
      const fallbackReason = failureReason(fallbackError)
      if (fallbackReason === 'signed_out' || fallbackReason === 'unauthorized') {
        throw fallbackError
      }
      if (reason === 'unauthorized' || reason === 'unreachable') {
        throw error
      }
      throw fallbackError
    }
  }
}

async function allPages<T>(
  page: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>,
) {
  const items: T[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const result = await page(cursor)
    for (const item of result.items) {
      items.push(item)
    }
    cursor = result.nextCursor
    if (cursor !== undefined) {
      if (seen.has(cursor)) {
        throw new Error('Repeated cursor')
      }
      seen.add(cursor)
    }
  } while (cursor !== undefined)
  return items
}

export function tools(client: Client, signal?: AbortSignal) {
  return allPages(async (cursor) => {
    // Skip Client.listTools' dynamic compilation of upstream output schemas on Workers.
    const { tools, nextCursor } = await client.request(
      { method: 'tools/list', params: { cursor } },
      ListToolsResultSchema,
      { ...operation, signal },
    )
    return { items: tools, nextCursor }
  })
}

export function prompts(client: Client, signal?: AbortSignal) {
  return allPages(async (cursor) => {
    const { prompts, nextCursor } = await client.listPrompts({ cursor }, { ...operation, signal })
    return { items: prompts, nextCursor }
  })
}

export function resources(client: Client, signal?: AbortSignal) {
  return allPages(async (cursor) => {
    const { resources, nextCursor } = await client.listResources({ cursor }, { ...operation, signal })
    return { items: resources, nextCursor }
  })
}

export function templates(client: Client, signal?: AbortSignal) {
  return allPages(async (cursor) => {
    const { resourceTemplates, nextCursor } = await client.listResourceTemplates(
      { cursor },
      { ...operation, signal },
    )
    return { items: resourceTemplates, nextCursor }
  })
}

export async function checkConnection(connection: ConnectionInput): Promise<TestResult> {
  let client: Client | undefined
  try {
    client = await connectUpstream(connection)
    const capabilities = client.getServerCapabilities()
    const [toolList, promptList, resourceList] = await Promise.all([
      capabilities?.tools ? tools(client) : [],
      capabilities?.prompts ? prompts(client) : [],
      capabilities?.resources ? resources(client) : [],
    ])
    return {
      ok: true,
      counts: {
        tools: toolList.length,
        prompts: promptList.length,
        resources: resourceList.length,
      },
      serverName: client.getServerVersion()?.name,
    }
  } catch (error) {
    return { ok: false, reason: failureReason(error) }
  } finally {
    await client?.close()
  }
}
