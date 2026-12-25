import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import { Check, Copy, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import { BackLink, ErrorScreen, LoadingRows, Spinner } from '@/components/common'
import { ItemBrowser } from '@/components/item-browser'
import type { Entry } from '@/components/item-browser'
import {
  Details,
  PromptPanel,
  ResourcePanel,
  TemplatePanel,
  ToolPanel,
} from '@/components/item-panels'
import { ServerMenu, ServerSwitch, SignInButton, TokenButton } from '@/components/server-actions'
import { ServerForm } from '@/components/server-form'
import { StatusChip, statusOf, useCopy } from '@/components/signal'
import { Button } from '@/components/ui/button'
import * as m from '@/paraglide/messages.js'
import { getLocale } from '@/paraglide/runtime.js'
import { message, testMessage, upstreamQuery } from '@/queries/bridge'
import { itemsQuery } from '@/queries/explore'
import type { ServerItems, UpstreamView } from '@/server/types'

const tabs = ['tools', 'resources', 'prompts', 'settings'] as const
type Tab = (typeof tabs)[number]

const view = z.object({
  tab: z.enum(tabs).optional().catch(undefined),
  // The chosen tool, prompt or resource.
  item: z.string().optional().catch(undefined),
  focus: z.enum(['token', 'app']).optional().catch(undefined),
})

export const Route = createFileRoute('/servers/$slug')({
  validateSearch: view,
  loader: async ({ context }) => {
    if (context.status.signedIn) {
      await context.queryClient.ensureQueryData(upstreamQuery)
    }
  },
  component: ServerPage,
  errorComponent: ErrorScreen,
  pendingComponent: LoadingRows,
})

function ServerPage() {
  const { slug } = Route.useParams()
  const { data: servers } = useSuspenseQuery(upstreamQuery)
  // A renamed server's link changes just before or after the list does. Keep showing it.
  const found = servers.find((row) => row.slug === slug)
  const [shown, setShown] = useState(found?.id)
  if (found && found.id !== shown) {
    setShown(found.id)
  }
  const server = found ?? servers.find((row) => row.id === shown)
  return server ? (
    <ServerView key={server.id} server={server} />
  ) : (
    <>
      <BackLink />
      <Notice title={m.server_missing()}>
        <Button asChild>
          <Link to="/">{m.nav_servers()}</Link>
        </Button>
      </Notice>
    </>
  )
}

function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="grid min-h-[240px] place-content-center justify-items-center gap-5 border-2 border-dashed border-frame p-6 text-center">
      <p className="max-w-md text-lg font-semibold">{title}</p>
      {children}
    </div>
  )
}

function ServerLink({ link }: { link: string }) {
  const { copied, copy } = useCopy()
  const label = copied ? m.common_copied() : m.servers_copy()
  return (
    <div className="flex w-fit max-w-full items-center border-2 border-frame bg-surface ps-3">
      <span className="min-w-0 py-2 font-mono text-[13px] select-all [overflow-wrap:anywhere]">
        {link}
      </span>
      <Button variant="ghost" size="icon" aria-label={label} onClick={() => void copy(link)}>
        {copied ? <Check /> : <Copy />}
      </Button>
    </div>
  )
}

function Tabs({
  current,
  counts,
}: {
  current: Tab
  counts: Partial<Record<Tab, number>> | null
}) {
  const format = new Intl.NumberFormat(getLocale())
  const labels = {
    tools: m.common_tools_label,
    resources: m.common_resources_label,
    prompts: m.common_prompts_label,
    settings: m.nav_settings,
  }
  return (
    <nav aria-label={m.server_sections()} className="page-tabs">
      {tabs.map((tab) => (
        <Link
          key={tab}
          to="."
          search={{ tab }}
          resetScroll={false}
          preload={false}
          aria-current={tab === current ? 'page' : undefined}
          className="mono-label large"
        >
          {labels[tab]()}
          {counts?.[tab] !== undefined && (
            <span className="text-muted-foreground">{format.format(counts[tab])}</span>
          )}
        </Link>
      ))}
    </nav>
  )
}

function entriesOf(tab: Exclude<Tab, 'settings'>, id: string, items: ServerItems) {
  if (tab === 'tools') {
    return [
      {
        entries: items.tools.map(
          (tool): Entry => ({
            id: tool.name,
            name: tool.title ?? tool.name,
            exact: !tool.title,
            description: tool.description,
            panel: () => <ToolPanel serverId={id} tool={tool} />,
          }),
        ),
      },
    ]
  }
  if (tab === 'prompts') {
    return [
      {
        entries: items.prompts.map(
          (prompt): Entry => ({
            id: prompt.name,
            name: prompt.title ?? prompt.name,
            exact: !prompt.title,
            description: prompt.description,
            panel: () => <PromptPanel serverId={id} prompt={prompt} />,
          }),
        ),
      },
    ]
  }
  const resources = items.resources.map(
    (resource): Entry => ({
      id: resource.uri,
      name: resource.title ?? resource.name,
      exact: false,
      description: resource.description ?? resource.uri,
      panel: () => <ResourcePanel serverId={id} resource={resource} />,
    }),
  )
  const templates = items.templates.map(
    (item): Entry => ({
      id: item.uriTemplate,
      name: item.title ?? item.name,
      exact: false,
      description: item.description ?? item.uriTemplate,
      panel: () => <TemplatePanel serverId={id} item={item} />,
    }),
  )
  return templates.length
    ? [
        { label: m.common_resources_label(), entries: resources },
        { label: m.resource_templates(), entries: templates },
      ]
    : [{ entries: resources }]
}

const nothing = {
  tools: m.explore_no_tools,
  resources: m.explore_no_resources,
  prompts: m.explore_no_prompts,
}

function ServerView({ server }: { server: UpstreamView }) {
  const { status: app } = Route.useRouteContext()
  const { tab = 'tools', item, focus } = Route.useSearch()
  const navigate = Route.useNavigate()
  const status = statusOf(server)
  const blocked = server.tokenUnreadable
    ? 'token'
    : server.signIn && server.signIn.state !== 'connected'
      ? 'signin'
      : null
  const items = useQuery({ ...itemsQuery(server.id), enabled: !blocked })
  const [saves, setSaves] = useState(0)
  const reply = items.data
  const counts = reply?.ok
    ? {
        tools: reply.value.tools.length,
        resources: reply.value.resources.length + reply.value.templates.length,
        prompts: reply.value.prompts.length,
      }
    : null

  async function refresh() {
    const { data, error } = await items.refetch()
    if (error || !data) {
      toast.error(message(error))
    } else if (data.ok) {
      const { tools, prompts, resources } = data.value
      toast.success(
        testMessage({
          ok: true,
          counts: {
            tools: tools.length,
            prompts: prompts.length,
            resources: resources.length,
          },
        }),
      )
    } else if (data.reason !== 'rejected') {
      toast.error(testMessage({ ok: false, reason: data.reason }))
    }
  }

  function content() {
    if (tab === 'settings') {
      return (
        <div className="max-w-3xl">
          <ServerForm
            // Start again from what was saved: secrets leave the page, and hints match.
            key={saves + (focus ?? '')}
            server={server}
            focus={focus}
            origin={app.origin}
            onSaved={async (saved) => {
              await navigate({
                to: '/servers/$slug',
                params: { slug: saved.slug },
                search: { tab: 'settings' },
                replace: true,
                resetScroll: false,
              })
              setSaves((count) => count + 1)
            }}
          />
        </div>
      )
    }
    if (blocked) {
      return (
        <Notice title={blocked === 'token' ? m.servers_token_needed() : m.server_sign_in_first()}>
          {blocked === 'token' ? <TokenButton server={server} /> : <SignInButton server={server} />}
        </Notice>
      )
    }
    if (reply?.ok) {
      const groups = entriesOf(tab, server.id, reply.value)
      return groups.some((group) => group.entries.length) ? (
        <ItemBrowser key={tab} groups={groups} selected={item} />
      ) : (
        <Notice title={nothing[tab]()} />
      )
    }
    if (items.isFetching || (!reply && !items.error)) {
      return (
        <Notice title={m.explore_loading({ name: server.name })}>
          <Spinner />
        </Notice>
      )
    }
    return (
      <Notice
        title={
          reply && reply.reason !== 'rejected'
            ? testMessage({ ok: false, reason: reply.reason })
            : message(items.error)
        }
      >
        <div className="flex flex-wrap justify-center gap-3">
          <Button onClick={() => void refresh()}>{m.explore_retry()}</Button>
          <Button variant="outline" asChild>
            <Link to="." search={{ tab: 'settings' }} resetScroll={false}>
              {m.nav_settings()}
            </Link>
          </Button>
        </div>
      </Notice>
    )
  }

  const instructions = reply?.ok && reply.value.instructions
  return (
    <>
      <div>
        <BackLink />
        <div className="mt-2 flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
          <div className="min-w-0">
            <StatusChip server={server} />
            <h1
              className="display page-title compact mt-3 pb-1 [overflow-wrap:anywhere]"
              tabIndex={-1}
            >
              {server.name}
            </h1>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <ServerSwitch server={server} />
            {!blocked && (
              <Button
                variant="outline"
                disabled={items.isFetching}
                aria-busy={items.isFetching}
                onClick={() => void refresh()}
              >
                {items.isFetching ? <Spinner /> : <RefreshCw />}
                {m.explore_refresh()}
              </Button>
            )}
            <ServerMenu server={server} leave={() => navigate({ to: '/', replace: true })} />
          </div>
        </div>
        <div className="mt-5 grid gap-2">
          <ServerLink link={server.mcpUrl} />
          <p className="hint">{status === 'off' ? m.server_off_help() : m.server_link_help()}</p>
        </div>
        {instructions && (
          <div className="mt-2">
            <Details label={m.server_notes()}>
              <p className="max-w-3xl whitespace-pre-line [overflow-wrap:anywhere]">
                {instructions}
              </p>
            </Details>
          </div>
        )}
      </div>
      <Tabs current={tab} counts={counts ?? server.counts} />
      {content()}
    </>
  )
}
