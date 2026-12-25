import { ErrorCode, isJSONRPCRequest, McpError } from '@modelcontextprotocol/sdk/types.js'
import type { RequestId } from '@modelcontextprotocol/sdk/types.js'
import { waitUntil } from 'cloudflare:workers'
import { recordCall } from '../calls'
import type { CallOutcome } from '../types'
import type { RoutedToolCall } from './bridge'
import { parsePrefix } from './naming'

type Target = { id: string; name: string; slug: string }
type Pending = { upstream: Target | null; tool: string; input: unknown }

// Keep a fallback even if no tools handler is installed. A resolved app call can
// override the tentative target before its result or a disconnect settles it.
export function trackCalls(
  message: unknown,
  startedAt: number,
  clientId: string,
  rows: Target[],
  merged: boolean,
  signal: AbortSignal,
) {
  const pending = new Map<RequestId, Pending>()
  const messages: unknown[] = Array.isArray(message) ? message : [message]
  for (const request of messages) {
    if (!isJSONRPCRequest(request) || request.method !== 'tools/call') {
      continue
    }
    const name = request.params?.name
    if (typeof name !== 'string') {
      continue
    }
    const prefix = merged ? parsePrefix(name, '__') : null
    const row = merged ? rows.find((r) => r.slug === prefix?.slug) : rows[0]
    pending.set(request.id, {
      upstream: row ?? null,
      tool: row && prefix ? prefix.original : name,
      input: request.params?.arguments ?? {},
    })
  }

  function finish(id: RequestId, outcome: CallOutcome, output?: unknown) {
    const call = pending.get(id)
    if (!call) {
      return
    }
    pending.delete(id)
    return recordCall({
      ...call,
      startedAt,
      clientId,
      output,
      outcome: signal.aborted ? 'canceled' : outcome,
    })
  }

  function onToolCall(id: RequestId, routed: RoutedToolCall | null) {
    const call = pending.get(id)
    if (!call) {
      return
    }
    if (!routed) {
      fail(id, 'failed')
      return
    }
    call.upstream = rows.find((row) => row.slug === routed.slug) ?? null
    call.tool = routed.name
    waitUntil(
      routed.reply.then(
        ({ content, structuredContent, isError }) =>
          finish(id, isError ? 'error' : 'ok', {
            content,
            structuredContent,
            isError: isError ?? false,
          }),
        (error: unknown) => {
          if (
            error instanceof McpError &&
            error.code !== ErrorCode.RequestTimeout &&
            error.code !== ErrorCode.ConnectionClosed
          ) {
            return finish(id, 'error', error.message.replace(/^MCP error -?\d+: /, ''))
          }
          return finish(id, 'failed')
        },
      ),
    )
  }

  function fail(id: RequestId, outcome: 'canceled' | 'failed') {
    const recording = finish(id, outcome)
    if (recording) {
      waitUntil(recording)
    }
  }

  function end(outcome: 'canceled' | 'failed') {
    for (const id of pending.keys()) {
      fail(id, outcome)
    }
  }

  return { hasCalls: pending.size > 0, onToolCall, end }
}
