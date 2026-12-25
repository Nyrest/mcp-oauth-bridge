import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { waitUntil } from 'cloudflare:workers'
import { z } from 'zod'
import { recordCall } from '../calls'
import { connectionDetails } from '../mcp/credentials'
import { callTool, getPrompt, listItems, readResource } from '../mcp/explore'
import type { ConnectionInput } from '../mcp/upstream-client'
import { requireOwner } from '../middleware'
import type { CallOutcome, Result, ServerReply, ToolOutput } from '../types'
import { byIdentifier, saveCheck, validate } from '../saved-upstream'

const field = z.string().min(1)
const byId = z.strictObject({ id: field })
const tool = byId.extend({ name: field, arguments: z.record(z.string(), z.json()) })
const prompt = byId.extend({ name: field, arguments: z.record(z.string(), z.string()) })

async function explore<Input extends { id: string }, T>(
  data: Input | null,
  action: (
    connection: ConnectionInput,
    signal: AbortSignal,
    input: Input,
  ) => Promise<ServerReply<T>>,
): Promise<Result<ServerReply<T>>> {
  if (!data) {
    return { ok: false, code: 'invalid_input' }
  }
  const row = await byIdentifier(data.id)
  if (!row) {
    return { ok: false, code: 'not_found' }
  }
  return { ok: true, data: await action(connectionDetails(row), getRequest().signal, data) }
}

export const listServerItems = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(byId))
  .handler(({ data }) =>
    explore(data, async (connection, signal, { id }) => {
      const reply = await listItems(connection, signal)
      await saveCheck(
        id,
        reply.ok
          ? {
              tools: reply.value.tools.length,
              prompts: reply.value.prompts.length,
              resources: reply.value.resources.length,
            }
          : null,
      )
      return reply
    }),
  )

export const callServerTool = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(tool))
  .handler(async ({ data }): Promise<Result<ServerReply<ToolOutput>>> => {
    if (!data) {
      return { ok: false, code: 'invalid_input' }
    }
    const { name, arguments: args } = data
    const signal = getRequest().signal
    const row = await byIdentifier(data.id)
    const startedAt = Date.now()
    let ms: number | undefined
    let outcome: CallOutcome = 'failed'
    let output: unknown
    try {
      if (!row) {
        return { ok: false, code: 'not_found' }
      }
      const reply = await callTool(
        connectionDetails(row),
        signal,
        { name, arguments: args },
        (value) => {
          output = value
        },
      )
      ms = reply.ms
      if (reply.ok) {
        outcome = reply.value.isError ? 'error' : 'ok'
      } else if (reply.reason === 'rejected') {
        outcome = 'error'
        output ??= reply.detail
      }
      return { ok: true, data: reply }
    } finally {
      waitUntil(
        recordCall({
          startedAt,
          ms,
          clientId: null,
          upstream: row ?? null,
          tool: name,
          outcome: signal.aborted ? 'canceled' : outcome,
          input: args,
          output,
        }),
      )
    }
  })

export const readServerResource = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(byId.extend({ uri: field })))
  .handler(({ data }) =>
    explore(data, (connection, signal, { uri }) => readResource(connection, signal, uri)),
  )

export const getServerPrompt = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(validate(prompt))
  .handler(({ data }) =>
    explore(data, (connection, signal, { name, arguments: args }) =>
      getPrompt(connection, signal, { name, arguments: args }),
    ),
  )
