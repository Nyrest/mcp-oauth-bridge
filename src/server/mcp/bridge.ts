import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  CompleteRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import type { ContentBlock, ServerCapabilities } from '@modelcontextprotocol/sdk/types.js'
import { parsePrefix, prefixName, prefixUri } from './naming'
import {
  failureReason,
  implementation,
  operation,
  prompts,
  resources,
  templates,
  tools,
} from './upstream-client'

type Upstream = { slug: string; client: Client }
type Capability = 'tools' | 'prompts' | 'resources' | 'completions'

function prefixContent(slug: string, block: ContentBlock): ContentBlock {
  if (block.type === 'resource_link') {
    return { ...block, name: prefixName(slug, block.name), uri: prefixUri(slug, block.uri) }
  }
  if (block.type === 'resource') {
    const resource = { ...block.resource, uri: prefixUri(slug, block.resource.uri) }
    return { ...block, resource }
  }
  return block
}

export function logFailure(slug: string, method: string, reason: string) {
  // Transport errors may contain upstream response bodies or credentials.
  // oxlint-disable-next-line no-console -- structured Workers observability event
  console.warn(JSON.stringify({ event: 'upstream_failure', slug, method, reason }))
}

export function createBridge(upstreams: Upstream[], merged = upstreams.length > 1) {
  const capabilities: ServerCapabilities = {}
  for (const { client } of upstreams) {
    const available = client.getServerCapabilities()
    for (const kind of ['tools', 'prompts', 'resources', 'completions'] as const) {
      if (available?.[kind]) {
        capabilities[kind] = {}
      }
    }
  }
  const server = new Server(implementation, { capabilities })

  async function list<T>(
    kind: Capability,
    load: (client: Client) => Promise<T[]>,
    rename: (slug: string, item: T) => T,
  ) {
    const sources = upstreams.filter(({ client }) => client.getServerCapabilities()?.[kind])
    const pages = await Promise.allSettled(sources.map(({ client }) => load(client)))
    return pages.flatMap((page, index) => {
      const { slug } = sources[index]
      if (page.status === 'rejected') {
        logFailure(slug, load.name, failureReason(page.reason))
        return []
      }
      return merged ? page.value.map((item) => rename(slug, item)) : page.value
    })
  }

  async function forward<T>(
    kind: Capability,
    value: string,
    separator: '__' | '+',
    call: (client: Client, original: string, slug: string) => Promise<T>,
  ) {
    const target = merged
      ? parsePrefix(value, separator)
      : { slug: upstreams[0]?.slug, original: value }
    const source = upstreams.find(({ slug }) => slug === target?.slug)
    if (!target || !source?.client.getServerCapabilities()?.[kind]) {
      throw new McpError(ErrorCode.InvalidParams, 'Unknown upstream or unsupported operation')
    }
    try {
      return await call(source.client, target.original, source.slug)
    } catch (error) {
      logFailure(source.slug, kind, failureReason(error))
      throw new McpError(ErrorCode.InternalError, 'Upstream request failed')
    }
  }

  if (capabilities.tools) {
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: await list('tools', tools, (slug, tool) => ({
        ...tool,
        name: prefixName(slug, tool.name),
      })),
    }))
    server.setRequestHandler(CallToolRequestSchema, ({ params }) =>
      forward('tools', params.name, '__', async (client, name, slug) => {
        const result = await client.request(
          { method: 'tools/call', params: { ...params, name } },
          CallToolResultSchema,
          operation,
        )
        if (!merged) {
          return result
        }
        return { ...result, content: result.content.map((block) => prefixContent(slug, block)) }
      }),
    )
  }

  if (capabilities.prompts) {
    server.setRequestHandler(ListPromptsRequestSchema, async () => ({
      prompts: await list('prompts', prompts, (slug, prompt) => ({
        ...prompt,
        name: prefixName(slug, prompt.name),
      })),
    }))
    server.setRequestHandler(GetPromptRequestSchema, ({ params }) =>
      forward('prompts', params.name, '__', async (client, name, slug) => {
        const result = await client.getPrompt({ ...params, name }, operation)
        if (!merged) {
          return result
        }
        return {
          ...result,
          messages: result.messages.map((message) => ({
            ...message,
            content: prefixContent(slug, message.content),
          })),
        }
      }),
    )
  }

  if (capabilities.resources) {
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
      resources: await list('resources', resources, (slug, resource) => ({
        ...resource,
        name: prefixName(slug, resource.name),
        uri: prefixUri(slug, resource.uri),
      })),
    }))
    server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
      resourceTemplates: await list('resources', templates, (slug, template) => ({
        ...template,
        name: prefixName(slug, template.name),
        uriTemplate: prefixUri(slug, template.uriTemplate),
      })),
    }))
    server.setRequestHandler(ReadResourceRequestSchema, ({ params }) =>
      forward('resources', params.uri, '+', async (client, uri, slug) => {
        const result = await client.readResource({ ...params, uri }, operation)
        if (!merged) {
          return result
        }
        return {
          ...result,
          contents: result.contents.map((item) => ({ ...item, uri: prefixUri(slug, item.uri) })),
        }
      }),
    )
  }

  if (capabilities.completions) {
    server.setRequestHandler(CompleteRequestSchema, ({ params }) => {
      const { ref } = params
      if (ref.type === 'ref/prompt') {
        return forward('completions', ref.name, '__', (client, name) =>
          client.complete({ ...params, ref: { ...ref, name } }, operation),
        )
      }
      return forward('completions', ref.uri, '+', (client, uri) =>
        client.complete({ ...params, ref: { ...ref, uri } }, operation),
      )
    })
  }
  return server
}
