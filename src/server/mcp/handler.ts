import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { ErrorCode, isInitializeRequest, isJSONRPCRequest } from '@modelcontextprotocol/sdk/types.js'
import { and, eq, sql } from 'drizzle-orm'
import { getAppSecret } from '../crypto'
import { getDb } from '../db'
import { upstream } from '../db/schema'
import { verifyMcpRequest } from '../mcp-auth'
import { createBridge, logFailure } from './bridge'
import {
  loadSubscriptions,
  readExtensions,
  saveExtensions,
  subscriptionStore,
} from './connection-state'
import { connectionDetails } from './credentials'
import { slugError } from './naming'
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

/** Keeps upstream connections open until the response body has been fully sent or dropped. */
function finishWith(
  response: Response,
  cleanup: () => Promise<void>,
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
  const done = async () => {
    clearTimeout(timer)
    await cleanup()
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
      await reader.cancel(reason).catch(() => undefined)
      await done()
    },
  })
  return new Response(body, { status: response.status, headers: response.headers })
}

export async function handleMcp(request: Request, slug?: string) {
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
  const rows = await getDb()
    .select()
    .from(upstream)
    .where(and(eq(upstream.enabled, true), selected))
  if (target.kind === 'single' && rows.length === 0) {
    return notFound()
  }

  let message: unknown
  if (!events) {
    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
      return jsonRpcError(413, ErrorCode.InvalidRequest, 'Request too large')
    }
    try {
      message = await request.json()
    } catch {
      return jsonRpcError(400, ErrorCode.ParseError, 'Parse error')
    }
  }
  let extensions = access.clientExtensions
  if (isInitializeRequest(message)) {
    // Remember what the client supports (e.g. MCP Apps) for its later stateless requests.
    extensions = readExtensions(message.params.capabilities.extensions)
    await saveExtensions(connectionId, extensions)
  }

  const attempts = await Promise.allSettled(
    rows.map(async (row) => {
      // Event streams can lose authorization after connect has already resolved.
      const client = await connectUpstream(connectionDetails(row), extensions, (reason) => {
        logFailure(row.slug, 'events', reason)
      })
      return { slug: row.slug, client }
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
    logFailure(rows[index].slug, 'connect', reason)
    return []
  })

  // A transient failure must not change the names used to address healthy peers.
  const { server, syncSubscriptions } = createBridge(sources, {
    merged: rows.length > 1,
    subscriptions: subscriptionStore(connectionId),
  })
  let interval: ReturnType<typeof setInterval> | undefined
  let closed: Promise<void> | undefined
  const cleanup = () => {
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
