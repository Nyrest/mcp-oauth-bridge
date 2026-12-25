import { MAX_BATCH_SIZE, readRequestBody } from '@modelcontextprotocol/sdk/server/requestBody.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import {
  ErrorCode,
  isInitializeRequest,
  isJSONRPCRequest,
} from '@modelcontextprotocol/sdk/types.js'
import type { JSONRPCRequest } from '@modelcontextprotocol/sdk/types.js'
import { waitUntil } from 'cloudflare:workers'
import { eq, sql } from 'drizzle-orm'
import { mergeDisabledItems, parseDisabledItems } from '@/lib/disabled-items'
import { getAppSecret } from '../crypto'
import { getDb } from '../db'
import { upstream } from '../db/schema'
import { verifyMcpRequest } from '../mcp-auth'
import { createBridge, logFailure } from './bridge'
import { trackCalls } from './call-log'
import {
  loadSubscriptions,
  readExtensions,
  saveExtensions,
  subscriptionStore,
} from './connection-state'
import { connectionDetails } from './credentials'
import { parsePrefix, slugError } from './naming'
import { connectUpstream, failureReason, UnreadableCredentialsError } from './upstream-client'

const MAX_BODY_BYTES = 4 * 1024 * 1024
// Event streams end after this long; MCP clients reopen them on their own.
const EVENT_STREAM_LIFETIME_MS = 30 * 60_000
const SUBSCRIPTION_SYNC_MS = 30_000

function notFound() {
  return Response.json({ error: 'not_found' }, { status: 404 })
}

function jsonRpcError(status: number, code: number, message: string) {
  return Response.json({ jsonrpc: '2.0', id: null, error: { code, message } }, { status })
}

/** The prefixed name or address a request is aimed at, or null if it isn't aimed at one server. */
function routedSlug({ method, params }: JSONRPCRequest) {
  const { name, uri, ref } = params ?? {}
  let value: unknown
  let separator: '__' | '+' = '__'
  if (method === 'tools/call' || method === 'prompts/get') {
    value = name
  } else if (method === 'resources/read' || method === 'resources/subscribe') {
    value = uri
    separator = '+'
  } else if (method === 'completion/complete' && typeof ref === 'object' && ref !== null) {
    if ('name' in ref) {
      value = ref.name
    } else if ('uri' in ref) {
      value = ref.uri
      separator = '+'
    }
  }
  return typeof value === 'string' ? (parsePrefix(value, separator)?.slug ?? null) : null
}

/** The only servers a message needs, or null for all of them, so a slow one can't hold up the rest. */
function neededSlugs(message: unknown, merged: boolean, selected: ReadonlySet<string>) {
  const needed = new Set<string>()
  const messages: unknown[] = Array.isArray(message) ? message : [message]
  for (const item of messages) {
    // The bridge answers pings and takes notifications itself.
    if (!isJSONRPCRequest(item) || item.method === 'ping') {
      continue
    }
    const slug = merged ? routedSlug(item) : null
    // An unknown prefix may be part of a tool's own name, which is looked up on every server.
    if (slug === null || !selected.has(slug)) {
      return null
    }
    needed.add(slug)
  }
  return needed
}

/** Keeps upstream connections open until the response body has been fully sent or dropped. */
function finishWith(
  response: Response,
  cleanup: (canceled?: boolean) => Promise<void>,
  lifetimeMs?: number,
): Response {
  if (!response.body) {
    return response
  }
  const reader = response.body.getReader()
  const timer =
    lifetimeMs === undefined
      ? undefined
      : setTimeout(() => {
          reader.cancel().catch(() => undefined)
        }, lifetimeMs)
  const done = async (canceled = false) => {
    clearTimeout(timer)
    await cleanup(canceled)
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read()
        if (chunk.done) {
          controller.close()
          await done()
          return
        }
        const bytes: unknown = chunk.value
        if (!ArrayBuffer.isView(bytes)) {
          throw new TypeError('Expected a byte stream')
        }
        controller.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
      } catch (error) {
        controller.error(error)
        await done()
      }
    },
    async cancel(reason) {
      await Promise.all([done(true), reader.cancel(reason).catch(() => undefined)])
    },
  })
  return new Response(body, { status: response.status, headers: response.headers })
}

export async function handleMcp(request: Request, slug?: string) {
  const startedAt = Date.now()
  if (!getAppSecret()) {
    return new Response('Service unavailable', { status: 503 })
  }
  const access = await verifyMcpRequest(
    request,
    slug === undefined ? { kind: 'unified' } : { kind: 'single', slug },
  )
  if (!('target' in access)) {
    return access
  }
  // GET opens the event stream (list changes, resource updates, logs); POST carries messages.
  const events =
    request.method === 'GET' && (request.headers.get('accept') ?? '').includes('text/event-stream')
  if (request.method !== 'POST' && !events) {
    return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } })
  }
  const { target, connectionId } = access
  if (target.kind === 'single' && slugError(target.slug)) {
    return notFound()
  }
  const selected =
    target.kind === 'single'
      ? eq(upstream.slug, target.slug)
      : sql`${upstream.id} IN (SELECT value FROM json_each(${JSON.stringify(target.upstreamIds)}))`
  const merged = target.kind === 'unified' && target.upstreamIds.length > 1
  const selectedRows = access.missing ? [] : await getDb().select().from(upstream).where(selected)
  const rows = selectedRows.filter((row) => row.enabled)
  const unavailable = target.kind === 'single' && rows.length === 0

  let message: unknown
  if (!events) {
    try {
      const body = await readRequestBody(request, MAX_BODY_BYTES)
      if (body.tooLarge) {
        return unavailable
          ? notFound()
          : jsonRpcError(413, ErrorCode.InvalidRequest, 'Request too large')
      }
      message = JSON.parse(body.text)
      if (Array.isArray(message) && message.length > MAX_BATCH_SIZE) {
        return unavailable
          ? notFound()
          : jsonRpcError(400, ErrorCode.InvalidRequest, 'Batch too large')
      }
    } catch {
      if (unavailable) {
        return notFound()
      }
      return jsonRpcError(400, ErrorCode.ParseError, 'Parse error')
    }
  }
  const calls = trackCalls(
    message,
    startedAt,
    access.clientId,
    selectedRows,
    merged,
    request.signal,
  )
  if (unavailable) {
    calls.end('failed')
    return notFound()
  }
  let extensions = access.clientExtensions
  if (isInitializeRequest(message)) {
    // Remember what the client supports (e.g. MCP Apps) for its later stateless requests.
    extensions = readExtensions(message.params.capabilities.extensions)
    await saveExtensions(connectionId, extensions)
  }

  const needed = events
    ? null
    : neededSlugs(message, merged, new Set(selectedRows.map((row) => row.slug)))
  const targets = needed ? rows.filter((row) => needed.has(row.slug)) : rows
  const attempts = await Promise.allSettled(
    targets.map(async (row) => {
      // Event streams can lose authorization after connect has already resolved.
      const client = await connectUpstream(
        connectionDetails(row),
        extensions,
        (reason) => {
          logFailure(row.slug, 'events', reason)
        },
        request.signal,
      )
      return {
        slug: row.slug,
        client,
        disabled: mergeDisabledItems(
          parseDisabledItems(row.disabledItems),
          access.appDisabledItems?.[row.id],
        ),
      }
    }),
  )
  const sources = attempts.flatMap((attempt, index) => {
    if (attempt.status === 'fulfilled') {
      return [attempt.value]
    }
    const reason =
      attempt.reason instanceof UnreadableCredentialsError
        ? 'unreadable_credentials'
        : failureReason(attempt.reason)
    logFailure(targets[index].slug, 'connect', reason)
    return []
  })

  const { server, syncSubscriptions } = createBridge(sources, {
    merged,
    routed: needed !== null,
    onToolCall: calls.onToolCall,
    subscriptions: subscriptionStore(connectionId),
  })
  let interval: ReturnType<typeof setInterval> | undefined
  let closed: Promise<void> | undefined
  const disconnect = () => waitUntil(cleanup(true))
  const cleanup = (canceled = false) => {
    request.signal.removeEventListener('abort', disconnect)
    calls.end(canceled ? 'canceled' : 'failed')
    clearInterval(interval)
    closed ??= (async () => {
      await server.close()
      await Promise.allSettled(sources.map(({ client }) => client.close()))
    })()
    return closed
  }

  try {
    // Tool calls stream so progress and log messages reach the client while they run.
    const streamed = events || (isJSONRPCRequest(message) && message.method === 'tools/call')
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: !streamed,
    })
    await server.connect(transport)
    if (calls.hasCalls) {
      if (request.signal.aborted) {
        await cleanup(true)
        return new Response(null, { status: 499 })
      }
      request.signal.addEventListener('abort', disconnect, { once: true })
      if (!sources.some(({ client }) => client.getServerCapabilities()?.tools)) {
        calls.end('failed')
      }
    }

    if (events) {
      let subscribed: ReadonlySet<string> = new Set()
      let syncing = false
      const sync = async () => {
        if (syncing) {
          return
        }
        syncing = true
        try {
          subscribed = await syncSubscriptions(await loadSubscriptions(connectionId), subscribed)
        } catch (error) {
          logFailure('bridge', 'subscriptions', failureReason(error))
        } finally {
          syncing = false
        }
      }
      await sync()
      interval = setInterval(() => {
        sync().catch(() => undefined)
      }, SUBSCRIPTION_SYNC_MS)
    }

    const response = await transport.handleRequest(
      request,
      events ? undefined : { parsedBody: message },
    )
    if (!response.body) {
      await cleanup()
      return response
    }
    return finishWith(response, cleanup, events ? EVENT_STREAM_LIFETIME_MS : undefined)
  } catch (error) {
    await cleanup()
    throw error
  }
}
