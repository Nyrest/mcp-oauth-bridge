import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js'
import { UriTemplate } from '@modelcontextprotocol/sdk/shared/uriTemplate.js'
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
  LoggingMessageNotificationSchema,
  McpError,
  PromptListChangedNotificationSchema,
  ReadResourceRequestSchema,
  ResourceListChangedNotificationSchema,
  ResourceUpdatedNotificationSchema,
  SubscribeRequestSchema,
  ToolListChangedNotificationSchema,
  UnsubscribeRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import type {
  CallToolResult,
  ContentBlock,
  LoggingMessageNotification,
  RequestId,
  ServerCapabilities,
  ServerNotification,
} from '@modelcontextprotocol/sdk/types.js'
import { isItemDisabled } from '@/lib/disabled-items'
import type { DisabledItems } from '@/lib/disabled-items'
import { parsePrefix, prefixName, prefixUiMeta, prefixUri } from './naming'
import {
  failureReason,
  implementation,
  longOperation,
  operation,
  prompts,
  resources,
  templates,
  tools,
} from './upstream-client'

export type Upstream = { slug: string; client: Client; disabled?: DisabledItems }
export type RoutedToolCall = { slug: string; name: string; reply: Promise<CallToolResult> }
type Capability = 'tools' | 'prompts' | 'resources' | 'completions'
type Separator = '__' | '+'
type Extra = {
  requestId: RequestId
  signal: AbortSignal
  _meta?: { progressToken?: string | number }
  sendNotification: (notification: ServerNotification) => Promise<void>
}

/** Where the bridge keeps a connection's resource subscriptions between stateless requests. */
export type SubscriptionStore = {
  add: (uri: string) => Promise<void>
  remove: (uri: string) => Promise<void>
}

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

/** Combines what the upstreams offer. Notifications are relayed, so change and subscribe flags carry over. */
export function mergeCapabilities(upstreams: Upstream[]): ServerCapabilities {
  const merged: ServerCapabilities = {}
  for (const { client } of upstreams) {
    const offered = client.getServerCapabilities()
    if (!offered) {
      continue
    }
    if (offered.tools) {
      merged.tools = { listChanged: Boolean(merged.tools?.listChanged || offered.tools.listChanged) }
    }
    if (offered.prompts) {
      merged.prompts = {
        listChanged: Boolean(merged.prompts?.listChanged || offered.prompts.listChanged),
      }
    }
    if (offered.resources) {
      merged.resources = {
        listChanged: Boolean(merged.resources?.listChanged || offered.resources.listChanged),
        subscribe: Boolean(merged.resources?.subscribe || offered.resources.subscribe),
      }
    }
    if (offered.completions) {
      merged.completions = {}
    }
    if (offered.logging) {
      merged.logging = {}
    }
    if (offered.extensions) {
      // The first upstream to declare an extension sets its settings.
      merged.extensions = { ...offered.extensions, ...merged.extensions }
    }
  }
  return merged
}

export function mergeInstructions(upstreams: Upstream[], merged: boolean) {
  const parts = upstreams.flatMap(({ slug, client }) => {
    const text = client.getInstructions()?.trim()
    return text ? [{ slug, text }] : []
  })
  if (!merged) {
    return parts[0]?.text
  }
  if (upstreams.length === 0) {
    return undefined
  }
  const example = upstreams[0].slug
  return [
    `This server combines several MCP servers. Tool and prompt names start with the server's name and "__" (for example "${example}__search"). Resource addresses start with the server's name and "+".`,
    ...parts.map(({ slug, text }) => `## ${slug}\n\n${text}`),
  ].join('\n\n')
}

async function relay(send: () => Promise<void>) {
  try {
    await send()
  } catch {
    // No event stream is open for this request, or the client turned the feature off.
  }
}

function requestOptions(extra: Extra, long = false): RequestOptions {
  const token = extra._meta?.progressToken
  return {
    ...(long ? longOperation : operation),
    signal: extra.signal,
    ...(token !== undefined && {
      onprogress: (progress) => {
        extra
          .sendNotification({
            method: 'notifications/progress',
            params: { ...progress, progressToken: token },
          })
          .catch(() => undefined)
      },
    }),
  }
}

function matchesDisabledTemplate(disabled: DisabledItems | undefined, uri: string) {
  const blocked = disabled?.templates
  if (!blocked?.length) {
    return false
  }
  return blocked.some((pattern) => {
    if (pattern === uri) {
      return true
    }
    try {
      return new UriTemplate(pattern).match(uri) !== null
    } catch {
      return false
    }
  })
}

async function isResourceBlocked(source: Upstream, uri: string) {
  if (isItemDisabled(source.disabled, 'resources', uri)) {
    return true
  }
  if (!matchesDisabledTemplate(source.disabled, uri)) {
    return false
  }
  // An explicitly enabled concrete resource stays readable even if a broader template is off.
  try {
    const offered = await resources(source.client)
    return !offered.some((item) => item.uri === uri)
  } catch {
    return true
  }
}

export function createBridge(
  upstreams: Upstream[],
  options: {
    merged?: boolean
    /** Only the servers this request needs are connected, so it must not be an `initialize`. */
    routed?: boolean
    subscriptions?: SubscriptionStore
    onToolCall?: (id: RequestId, call: RoutedToolCall | null) => void
  } = {},
) {
  const merged = options.merged ?? upstreams.length > 1
  const capabilities = mergeCapabilities(upstreams)
  if (options.routed) {
    // Keep every handler, so an unavailable server gives a clear error and not "Method not found".
    capabilities.tools ??= {}
    capabilities.prompts ??= {}
    capabilities.completions ??= {}
    capabilities.resources = { ...capabilities.resources, subscribe: true }
  }
  if (!options.subscriptions && capabilities.resources) {
    capabilities.resources.subscribe = false
  }
  const server = new Server(implementation, {
    capabilities,
    instructions: mergeInstructions(upstreams, merged),
  })
  // The request being handled, so upstream log lines reach the caller's response stream.
  let active: Extra | undefined

  function route(value: string, separator: Separator) {
    const target = merged
      ? parsePrefix(value, separator)
      : { slug: upstreams[0]?.slug, original: value }
    const source = upstreams.find(({ slug }) => slug === target?.slug)
    return target && source ? { source, original: target.original } : null
  }

  function supports(source: Upstream, kind: Capability) {
    return Boolean(source.client.getServerCapabilities()?.[kind])
  }

  async function list<T>(
    kind: Capability,
    load: (client: Client) => Promise<T[]>,
    rename: (slug: string, item: T) => T,
    keep: (disabled: DisabledItems | undefined, item: T) => boolean,
  ) {
    const sources = upstreams.filter((source) => supports(source, kind))
    const pages = await Promise.allSettled(sources.map(({ client }) => load(client)))
    return pages.flatMap((page, index) => {
      const { slug, disabled } = sources[index]
      if (page.status === 'rejected') {
        logFailure(slug, load.name, failureReason(page.reason))
        return []
      }
      const allowed = page.value.filter((item) => keep(disabled, item))
      return merged ? allowed.map((item) => rename(slug, item)) : allowed
    })
  }

  async function forward<T>(
    kind: Capability,
    target: ReturnType<typeof route>,
    extra: Extra,
    call: (client: Client, original: string, slug: string) => Promise<T>,
  ) {
    if (!target || !supports(target.source, kind)) {
      if (kind === 'tools') {
        options.onToolCall?.(extra.requestId, null)
      }
      throw new McpError(ErrorCode.InvalidParams, 'Unknown upstream or unsupported operation')
    }
    active = extra
    try {
      return await call(target.source.client, target.original, target.source.slug)
    } catch (error) {
      if (error instanceof McpError && error.code !== ErrorCode.RequestTimeout) {
        // The upstream answered with a protocol error (bad arguments etc.); the caller needs it.
        throw error
      }
      logFailure(target.source.slug, kind, failureReason(error))
      throw new McpError(ErrorCode.InternalError, 'Upstream request failed')
    } finally {
      active = undefined
    }
  }

  // MCP Apps call their own tools by the upstream's original name. Accept it when exactly one
  // selected upstream has a tool with that name.
  async function routeTool(name: string) {
    const target = route(name, '__')
    if (target) {
      return isItemDisabled(target.source.disabled, 'tools', target.original) ? null : target
    }
    if (!merged) {
      return null
    }
    const sources = upstreams.filter((source) => supports(source, 'tools'))
    const found = await Promise.allSettled(sources.map(({ client }) => tools(client)))
    const owners = sources.filter(
      (source, index) =>
        !isItemDisabled(source.disabled, 'tools', name) &&
        found[index].status === 'fulfilled' &&
        found[index].value.some((tool) => tool.name === name),
    )
    return owners.length === 1 ? { source: owners[0], original: name } : null
  }

  for (const { slug, client, disabled } of upstreams) {
    client.setNotificationHandler(ToolListChangedNotificationSchema, () =>
      relay(() => server.sendToolListChanged()),
    )
    client.setNotificationHandler(PromptListChangedNotificationSchema, () =>
      relay(() => server.sendPromptListChanged()),
    )
    client.setNotificationHandler(ResourceListChangedNotificationSchema, () =>
      relay(() => server.sendResourceListChanged()),
    )
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, ({ params }) => {
      if (
        isItemDisabled(disabled, 'resources', params.uri) ||
        matchesDisabledTemplate(disabled, params.uri)
      ) {
        return Promise.resolve()
      }
      return relay(() =>
        server.sendResourceUpdated({
          ...params,
          uri: merged ? prefixUri(slug, params.uri) : params.uri,
        }),
      )
    })
    client.setNotificationHandler(LoggingMessageNotificationSchema, ({ params }) => {
      const message: LoggingMessageNotification['params'] = merged
        ? { ...params, logger: params.logger ? `${slug}/${params.logger}` : slug }
        : params
      const current = active
      return relay(() =>
        current
          ? current.sendNotification({ method: 'notifications/message', params: message })
          : server.sendLoggingMessage(message),
      )
    })
  }

  if (capabilities.tools) {
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: await list(
        'tools',
        tools,
        (slug, tool) => ({
          ...tool,
          name: prefixName(slug, tool.name),
          _meta: prefixUiMeta(slug, tool._meta),
        }),
        (disabled, tool) => !isItemDisabled(disabled, 'tools', tool.name),
      ),
    }))
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) =>
      forward('tools', await routeTool(params.name), extra, async (client, name, slug) => {
        const reply = client.request(
          { method: 'tools/call', params: { ...params, name } },
          CallToolResultSchema,
          requestOptions(extra, true),
        )
        options.onToolCall?.(extra.requestId, { slug, name, reply })
        const result = await reply
        if (!merged) {
          return result
        }
        return { ...result, content: result.content.map((block) => prefixContent(slug, block)) }
      }),
    )
  }

  if (capabilities.prompts) {
    server.setRequestHandler(ListPromptsRequestSchema, async () => ({
      prompts: await list(
        'prompts',
        prompts,
        (slug, prompt) => ({
          ...prompt,
          name: prefixName(slug, prompt.name),
        }),
        (disabled, prompt) => !isItemDisabled(disabled, 'prompts', prompt.name),
      ),
    }))
    server.setRequestHandler(GetPromptRequestSchema, ({ params }, extra) => {
      const target = route(params.name, '__')
      return forward(
        'prompts',
        target && !isItemDisabled(target.source.disabled, 'prompts', target.original)
          ? target
          : null,
        extra,
        async (client, name, slug) => {
          const result = await client.getPrompt({ ...params, name }, requestOptions(extra))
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
        },
      )
    })
  }

  if (capabilities.resources) {
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
      resources: await list(
        'resources',
        resources,
        (slug, resource) => ({
          ...resource,
          name: prefixName(slug, resource.name),
          uri: prefixUri(slug, resource.uri),
        }),
        (disabled, resource) => !isItemDisabled(disabled, 'resources', resource.uri),
      ),
    }))
    server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
      resourceTemplates: await list(
        'resources',
        templates,
        (slug, template) => ({
          ...template,
          name: prefixName(slug, template.name),
          uriTemplate: prefixUri(slug, template.uriTemplate),
        }),
        (disabled, template) => !isItemDisabled(disabled, 'templates', template.uriTemplate),
      ),
    }))
    server.setRequestHandler(ReadResourceRequestSchema, async ({ params }, extra) => {
      const target = route(params.uri, '+')
      const allowed = target && !(await isResourceBlocked(target.source, target.original))
      return forward(
        'resources',
        allowed ? target : null,
        extra,
        async (client, uri, slug) => {
          const result = await client.readResource({ ...params, uri }, requestOptions(extra))
          if (!merged) {
            return result
          }
          return {
            ...result,
            contents: result.contents.map((item) => ({ ...item, uri: prefixUri(slug, item.uri) })),
          }
        },
      )
    })
  }

  const store = options.subscriptions
  if (capabilities.resources?.subscribe && store) {
    const subscribable = async (uri: string) => {
      const target = route(uri, '+')
      if (
        !target?.source.client.getServerCapabilities()?.resources?.subscribe ||
        (await isResourceBlocked(target.source, target.original))
      ) {
        throw new McpError(ErrorCode.InvalidParams, 'This resource does not support updates')
      }
    }
    // Stored, then applied by the connection's event stream (GET), which outlives this request.
    server.setRequestHandler(SubscribeRequestSchema, async ({ params }) => {
      await subscribable(params.uri)
      await store.add(params.uri)
      return {}
    })
    server.setRequestHandler(UnsubscribeRequestSchema, async ({ params }) => {
      await store.remove(params.uri)
      return {}
    })
  }

  if (capabilities.completions) {
    server.setRequestHandler(CompleteRequestSchema, async ({ params }, extra) => {
      const { ref } = params
      if (ref.type === 'ref/prompt') {
        const target = route(ref.name, '__')
        return forward(
          'completions',
          target && !isItemDisabled(target.source.disabled, 'prompts', target.original)
            ? target
            : null,
          extra,
          (client, name) =>
            client.complete({ ...params, ref: { ...ref, name } }, requestOptions(extra)),
        )
      }
      const target = route(ref.uri, '+')
      const allowed =
        target &&
        !isItemDisabled(target.source.disabled, 'templates', target.original) &&
        !(await isResourceBlocked(target.source, target.original))
      return forward('completions', allowed ? target : null, extra, (client, uri) =>
        client.complete({ ...params, ref: { ...ref, uri } }, requestOptions(extra)),
      )
    })
  }

  /** Brings upstream subscriptions in line with the stored list. Returns what is now subscribed. */
  async function syncSubscriptions(wanted: Iterable<string>, current: ReadonlySet<string>) {
    const allowedWanted = new Set<string>()
    for (const uri of wanted) {
      const target = route(uri, '+')
      if (!target?.source.client.getServerCapabilities()?.resources?.subscribe) {
        continue
      }
      if (await isResourceBlocked(target.source, target.original)) {
        continue
      }
      allowedWanted.add(uri)
    }
    const next = new Set(allowedWanted)
    const changes = [
      ...[...next].flatMap((uri) => (current.has(uri) ? [] : [{ uri, subscribe: true }])),
      ...[...current].flatMap((uri) => (next.has(uri) ? [] : [{ uri, subscribe: false }])),
    ]
    const results = await Promise.allSettled(
      changes.map(async ({ uri, subscribe }) => {
        const target = route(uri, '+')
        if (!target?.source.client.getServerCapabilities()?.resources?.subscribe) {
          return
        }
        const params = { uri: target.original }
        await (subscribe
          ? target.source.client.subscribeResource(params, operation)
          : target.source.client.unsubscribeResource(params, operation))
      }),
    )
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        const { uri, subscribe } = changes[index]
        logFailure(route(uri, '+')?.source.slug ?? 'unknown', 'subscribe', failureReason(result.reason))
        // Try again on the next sync.
        if (subscribe) {
          next.delete(uri)
        } else {
          next.add(uri)
        }
      }
    })
    return next
  }

  return { server, syncSubscriptions }
}
