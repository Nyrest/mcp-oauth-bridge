import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { CallToolResultSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import type {
  CallToolResult,
  ContentBlock as Block,
  ReadResourceResult,
} from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type {
  ContentBlock,
  Json,
  JsonObject,
  PromptOutput,
  ResourceContent,
  ServerItems,
  ServerReply,
  ToolOutput,
} from '../types'
import {
  connectUpstream,
  failureReason,
  longOperation,
  operation,
  prompts,
  resources,
  templates,
  tools,
} from './upstream-client'
import type { ConnectionInput } from './upstream-client'

async function run<T>(
  connection: ConnectionInput,
  signal: AbortSignal,
  action: (client: Client) => Promise<T>,
  listing = false,
  onRejected?: (message: string) => void,
): Promise<ServerReply<T>> {
  const start = Date.now()
  let client: Client | undefined
  try {
    client = await connectUpstream(connection, undefined, undefined, signal)
    signal.throwIfAborted()
    const value = await action(client)
    return { ok: true, ms: Date.now() - start, value }
  } catch (error) {
    const ms = Date.now() - start
    if (
      !listing &&
      error instanceof McpError &&
      error.code !== ErrorCode.RequestTimeout &&
      error.code !== ErrorCode.ConnectionClosed
    ) {
      const detail = error.message.replace(/^MCP error -?\d+: /, '')
      onRejected?.(detail)
      return { ok: false, ms, reason: 'rejected', detail: detail.slice(0, 2000) }
    }
    return { ok: false, ms, reason: failureReason(error) }
  } finally {
    await client?.close()
  }
}

// Schemas and structured results are open JSON records from the wire.
const jsonObject = z.record(z.string(), z.json())
function stripMeta(value: Json): void {
  if (Array.isArray(value)) {
    value.forEach(stripMeta)
  } else if (value && typeof value === 'object') {
    delete value._meta
    Object.values(value).forEach(stripMeta)
  }
}

function json(record: unknown): JsonObject {
  const result = jsonObject.parse(record)
  stripMeta(result)
  return result
}

function named({
  name,
  title,
  description,
}: {
  name: string
  title?: string
  description?: string
}) {
  return {
    name,
    ...(title !== undefined && { title }),
    ...(description !== undefined && { description }),
  }
}

async function listTemplates(client: Client, signal: AbortSignal) {
  try {
    return await templates(client, signal)
  } catch (error) {
    if (error instanceof McpError && error.code === ErrorCode.MethodNotFound) {
      return []
    }
    throw error
  }
}

export function listItems(connection: ConnectionInput, signal: AbortSignal) {
  return run<ServerItems>(
    connection,
    signal,
    async (client) => {
      const caps = client.getServerCapabilities()
      const instructions = client.getInstructions()
      const [toolList, promptList, resourceList, templateList] = await Promise.all([
        caps?.tools ? tools(client, signal) : [],
        caps?.prompts ? prompts(client, signal) : [],
        caps?.resources ? resources(client, signal) : [],
        caps?.resources ? listTemplates(client, signal) : [],
      ])
      return {
        ...(instructions !== undefined && { instructions }),
        tools: toolList.map(
          ({ name, title, description, annotations, inputSchema, outputSchema }) => ({
            ...named({ name, title: title ?? annotations?.title, description }),
            inputSchema: json(inputSchema),
            ...(outputSchema && { outputSchema: json(outputSchema) }),
            ...(annotations?.readOnlyHint !== undefined && { readOnly: annotations.readOnlyHint }),
            ...(annotations?.destructiveHint !== undefined && {
              destructive: annotations.destructiveHint,
            }),
          }),
        ),
        prompts: promptList.map((prompt) => ({
          ...named(prompt),
          arguments: (prompt.arguments ?? []).map(({ name, description, required }) => ({
            ...named({ name, description }),
            required: required ?? false,
          })),
        })),
        resources: resourceList.map((resource) => ({
          ...named(resource),
          uri: resource.uri,
          ...(resource.mimeType !== undefined && { mimeType: resource.mimeType }),
          ...(resource.size !== undefined && { size: resource.size }),
        })),
        templates: templateList.map((template) => ({
          ...named(template),
          uriTemplate: template.uriTemplate,
          ...(template.mimeType !== undefined && { mimeType: template.mimeType }),
        })),
      }
    },
    true,
  )
}

function resource(item: ReadResourceResult['contents'][number]): ResourceContent {
  const { uri, mimeType } = item
  const base = { uri, ...(mimeType !== undefined && { mimeType }) }
  return 'text' in item ? { ...base, text: item.text } : { ...base, blob: item.blob }
}

function content(block: Block): ContentBlock {
  const { type } = block
  switch (type) {
    case 'text':
      return { type, text: block.text }
    case 'image':
    case 'audio':
      return { type, data: block.data, mimeType: block.mimeType }
    case 'resource':
      return { type, resource: resource(block.resource) }
    case 'resource_link':
      return { type: 'link', ...named(block), uri: block.uri }
  }
}

export function callTool(
  connection: ConnectionInput,
  signal: AbortSignal,
  params: { name: string; arguments: JsonObject },
  onOutput?: (output: CallToolResult | string) => void,
) {
  return run<ToolOutput>(
    connection,
    signal,
    async (client) => {
      const result = await client.request({ method: 'tools/call', params }, CallToolResultSchema, {
        ...longOperation,
        signal,
        onprogress: () => undefined,
      })
      const { content: blocks, structuredContent, isError = false } = result
      onOutput?.({ content: blocks, structuredContent, isError })
      return {
        isError,
        content: blocks.map(content),
        ...(structuredContent && { structured: json(structuredContent) }),
      }
    },
    false,
    onOutput,
  )
}

export function readResource(connection: ConnectionInput, signal: AbortSignal, uri: string) {
  return run(connection, signal, async (client) => {
    const result = await client.readResource({ uri }, { ...operation, signal })
    return result.contents.map(resource)
  })
}

export function getPrompt(
  connection: ConnectionInput,
  signal: AbortSignal,
  params: { name: string; arguments: Record<string, string> },
) {
  return run<PromptOutput>(connection, signal, async (client) => {
    const result = await client.getPrompt(params, { ...operation, signal })
    return {
      ...(result.description !== undefined && { description: result.description }),
      messages: result.messages.map((message) => ({
        role: message.role,
        content: content(message.content),
      })),
    }
  })
}
