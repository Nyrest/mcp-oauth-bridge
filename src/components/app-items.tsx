import { useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { useState } from 'react'
import { Spinner } from '@/components/common'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { countDisabledItems, isItemDisabled } from '@/lib/disabled-items'
import type { AppDisabledItems, DisabledItems, ItemKind } from '@/lib/disabled-items'
import * as m from '@/paraglide/messages.js'
import { getLocale } from '@/paraglide/runtime.js'
import { message, testMessage } from '@/queries/bridge'
import { itemsQuery } from '@/queries/explore'
import type { ServerItems, UpstreamView } from '@/server/types'

type ServerSummary = Pick<
  UpstreamView,
  'id' | 'name' | 'slug' | 'disabledItems' | 'tokenUnreadable' | 'signIn'
>

type Category = 'tools' | 'resources' | 'prompts'
const categories: Category[] = ['tools', 'resources', 'prompts']

type RowItem = {
  kind: ItemKind
  id: string
  name: string
  exact: boolean
  description?: string
}

function rowsFor(category: Category, items: ServerItems): { label?: string; rows: RowItem[] }[] {
  if (category === 'tools') {
    return [
      {
        rows: items.tools.map((tool) => ({
          kind: 'tools',
          id: tool.name,
          name: tool.title ?? tool.name,
          exact: !tool.title,
          description: tool.description,
        })),
      },
    ]
  }
  if (category === 'prompts') {
    return [
      {
        rows: items.prompts.map((prompt) => ({
          kind: 'prompts',
          id: prompt.name,
          name: prompt.title ?? prompt.name,
          exact: !prompt.title,
          description: prompt.description,
        })),
      },
    ]
  }
  const resourceRows: RowItem[] = items.resources.map((resource) => ({
    kind: 'resources',
    id: resource.uri,
    name: resource.title ?? resource.name,
    exact: false,
    description: resource.description ?? resource.uri,
  }))
  const templateRows: RowItem[] = items.templates.map((template) => ({
    kind: 'templates',
    id: template.uriTemplate,
    name: template.title ?? template.name,
    exact: false,
    description: template.description ?? template.uriTemplate,
  }))
  return templateRows.length
    ? [
        { label: m.common_resources_label(), rows: resourceRows },
        { label: m.resource_templates(), rows: templateRows },
      ]
    : [{ rows: resourceRows }]
}

function matches(row: RowItem, words: string[]) {
  if (!words.length) {
    return true
  }
  const text = [row.name, row.id, row.description].join(' ').toLowerCase()
  return words.every((word) => text.includes(word))
}

function ServerItemsEditor({
  server,
  appDisabled,
  pending,
  onToggle,
}: {
  server: ServerSummary
  appDisabled: DisabledItems | undefined
  pending?: boolean
  onToggle: (kind: ItemKind, items: string[], enabled: boolean) => void
}) {
  const [category, setCategory] = useState<Category>('tools')
  const [query, setQuery] = useState('')
  const format = new Intl.NumberFormat(getLocale())
  const blocked = server.tokenUnreadable
    ? 'token'
    : server.signIn && server.signIn.state !== 'connected'
      ? 'signin'
      : null
  const items = useQuery({ ...itemsQuery(server.id), enabled: !blocked })
  const reply = items.data

  if (blocked) {
    return (
      <div className="grid min-h-40 place-content-center justify-items-center gap-3 border-2 border-dashed border-frame p-6 text-center">
        <p className="text-sm font-medium">
          {blocked === 'token' ? m.servers_token_needed() : m.server_sign_in_first()}
        </p>
      </div>
    )
  }

  if (items.isFetching || (!reply && !items.error)) {
    return (
      <div className="grid min-h-40 place-content-center justify-items-center gap-3 p-6 text-center">
        <Spinner />
        <p className="text-sm text-muted-foreground">{m.explore_loading({ name: server.name })}</p>
      </div>
    )
  }

  if (!reply?.ok) {
    return (
      <div className="grid min-h-40 place-content-center justify-items-center gap-3 border-2 border-dashed border-frame p-6 text-center">
        <p className="text-sm font-medium">
          {reply && reply.reason !== 'rejected'
            ? testMessage({ ok: false, reason: reply.reason })
            : items.error
              ? message(items.error)
              : m.app_items_load_failed()}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => void items.refetch()}>
          {m.explore_retry()}
        </Button>
      </div>
    )
  }

  const labels = {
    tools: m.common_tools_label,
    resources: m.common_resources_label,
    prompts: m.common_prompts_label,
  }
  const empty = {
    tools: m.explore_no_tools,
    resources: m.explore_no_resources,
    prompts: m.explore_no_prompts,
  }

  const offered = reply.value

  function categoryCounts(cat: Category) {
    const all = rowsFor(cat, offered).flatMap((group) => group.rows)
    const enabled = all.filter(
      (row) =>
        !isItemDisabled(server.disabledItems, row.kind, row.id) &&
        !isItemDisabled(appDisabled, row.kind, row.id),
    ).length
    return { enabled, total: all.length }
  }

  const groups = rowsFor(category, offered)
  const allRows = groups.flatMap((group) => group.rows)
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const visibleGroups = groups
    .map((group) => ({ ...group, rows: group.rows.filter((row) => matches(row, words)) }))
    .filter((group) => group.rows.length > 0)

  return (
    <div className="grid min-h-0 flex-1 grid-rows-[auto_auto_minmax(0,1fr)] gap-3">
      <div className="grid grid-cols-3 gap-0.5 border-2 border-frame bg-frame">
        {categories.map((cat) => {
          const { enabled, total } = categoryCounts(cat)
          const active = cat === category
          return (
            <button
              key={cat}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setCategory(cat)
                setQuery('')
              }}
              className={
                'mono-label flex min-h-11 flex-wrap items-center justify-center gap-1.5 px-2 py-1.5 transition-colors ' +
                (active
                  ? 'bg-signal text-on-signal'
                  : 'bg-surface text-foreground hover:bg-paper')
              }
            >
              <span>{labels[cat]()}</span>
              <span className={active ? '' : 'text-muted-foreground'}>
                {enabled < total
                  ? `${format.format(enabled)}/${format.format(total)}`
                  : format.format(total)}
              </span>
            </button>
          )
        })}
      </div>

      {allRows.length > 6 ? (
        <div className="relative">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            className="ps-9"
            value={query}
            aria-label={m.explore_search()}
            placeholder={m.explore_search()}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      ) : (
        <div className="hidden" />
      )}

      <div className="min-h-0 overflow-y-auto border-2 border-frame bg-surface">
        {!allRows.length ? (
          <p className="hint p-6 text-center">{empty[category]()}</p>
        ) : !visibleGroups.length ? (
          <p className="hint p-6 text-center">{m.explore_no_match()}</p>
        ) : (
          visibleGroups.map(({ label, rows }, index) => {
            const groupAll =
              groups.find((group) => group.label === label)?.rows ?? rows
            const availableRows = groupAll.filter(
              (row) => !isItemDisabled(server.disabledItems, row.kind, row.id),
            )
            const enabledCount = availableRows.filter(
              (row) => !isItemDisabled(appDisabled, row.kind, row.id),
            ).length
            const groupKind = groupAll[0]?.kind
            const availableIds = availableRows.map((row) => row.id)
            return (
              <section key={label ?? index}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-paper/50 px-3 py-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {label && <h3 className="mono-label text-muted-foreground">{label}</h3>}
                    <span className="mono-label text-muted-foreground">
                      {m.items_enabled_count({
                        enabled: format.format(enabledCount),
                        total: format.format(groupAll.length),
                      })}
                    </span>
                  </div>
                  {groupKind && availableIds.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1">
                      {enabledCount < availableIds.length && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={pending}
                          onClick={() => onToggle(groupKind, availableIds, true)}
                        >
                          {m.items_enable_all()}
                        </Button>
                      )}
                      {enabledCount > 0 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={pending}
                          onClick={() => onToggle(groupKind, availableIds, false)}
                        >
                          {m.items_disable_all()}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                <ul>
                  {rows.map((row) => {
                    const serverOff = isItemDisabled(server.disabledItems, row.kind, row.id)
                    const appOff = isItemDisabled(appDisabled, row.kind, row.id)
                    const off = serverOff || appOff
                    return (
                      <li
                        key={`${row.kind}:${row.id}`}
                        className="flex items-start justify-between gap-3 border-b px-3 py-3 last:border-b-0"
                      >
                        <div className={'min-w-0 flex-1 ' + (off ? 'opacity-65' : '')}>
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={
                                'min-w-0 [overflow-wrap:anywhere] ' +
                                (row.exact ? 'font-mono text-[13px] font-semibold' : 'font-semibold')
                              }
                            >
                              {row.name}
                            </span>
                            {serverOff ? (
                              <span className="mono-label chip" data-status="off">
                                {m.app_items_server_off()}
                              </span>
                            ) : appOff ? (
                              <span className="mono-label chip" data-status="off">
                                {m.servers_off()}
                              </span>
                            ) : null}
                          </div>
                          {row.description && (
                            <p className="hint mt-1 line-clamp-2 [overflow-wrap:anywhere]">
                              {row.description}
                            </p>
                          )}
                        </div>
                        <div className="shrink-0 pt-0.5">
                          <Switch
                            checked={!off}
                            disabled={serverOff || pending}
                            aria-label={m.items_toggle_label({ name: row.name })}
                            onCheckedChange={(checked) => onToggle(row.kind, [row.id], checked)}
                          />
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })
        )}
      </div>
    </div>
  )
}

export function AppItemsDialog({
  open,
  onOpenChange,
  appName,
  servers,
  initialServerId,
  appDisabled,
  pending,
  onToggle,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  appName: string
  servers: ServerSummary[]
  initialServerId?: string
  appDisabled: AppDisabledItems
  pending?: boolean
  onToggle: (upstreamId: string, kind: ItemKind, items: string[], enabled: boolean) => void
}) {
  const [chosenId, setChosenId] = useState(initialServerId ?? servers[0]?.id)
  const active =
    servers.find((server) => server.id === chosenId) ??
    servers.find((server) => server.id === initialServerId) ??
    servers[0]
  const format = new Intl.NumberFormat(getLocale())

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85dvh] flex-col gap-4 p-5 sm:max-w-2xl sm:p-6">
        <DialogHeader className="text-start">
          <DialogTitle className="[overflow-wrap:anywhere]">
            {m.app_items_title({ app: appName })}
          </DialogTitle>
          <DialogDescription>{m.app_items_help()}</DialogDescription>
        </DialogHeader>
        {servers.length > 1 && (
          <div className="flex flex-wrap gap-2">
            {servers.map((server) => {
              const offCount = countDisabledItems(appDisabled[server.id])
              const selected = active?.id === server.id
              return (
                <button
                  key={server.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setChosenId(server.id)}
                  className={
                    'mono-label chip gap-1.5 transition-colors ' +
                    (selected ? 'bg-signal text-on-signal' : 'bg-surface hover:bg-paper')
                  }
                >
                  <span className="[overflow-wrap:anywhere]">{server.name}</span>
                  {offCount > 0 && (
                    <span className="opacity-80">
                      ({m.app_items_off_count({ count: format.format(offCount) })})
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )}
        {active && (
          <ServerItemsEditor
            key={active.id}
            server={active}
            appDisabled={appDisabled[active.id]}
            pending={pending}
            onToggle={(kind, items, enabled) => onToggle(active.id, kind, items, enabled)}
          />
        )}
        <DialogFooter showCloseButton />
      </DialogContent>
    </Dialog>
  )
}
