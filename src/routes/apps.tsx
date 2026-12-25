import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Pencil, SlidersHorizontal } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { AppItemsDialog } from '@/components/app-items'
import {
  Confirm,
  ErrorScreen,
  Initial,
  LoadingRows,
  PageHeader,
  showError,
  Spinner,
} from '@/components/common'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConnectionTicket } from '@/components/signal'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { countDisabledItems } from '@/lib/disabled-items'
import * as m from '@/paraglide/messages.js'
import { getLocale } from '@/paraglide/runtime.js'
import { appKeys, appsQuery, unwrap, upstreamQuery } from '@/queries/bridge'
import { useToggleAppItems } from '@/queries/servers'
import { disconnectApp, updateAppServers } from '@/server/fns/apps'
import type { ConnectedApp, UpstreamView } from '@/server/types'

export const Route = createFileRoute('/apps')({
  loader: async ({ context }) => {
    if (context.status.signedIn) {
      await Promise.all([
        context.queryClient.ensureQueryData(appsQuery),
        context.queryClient.ensureQueryData(upstreamQuery),
      ])
    }
    return { now: Date.now() }
  },
  component: Apps,
  errorComponent: ErrorScreen,
  pendingComponent: LoadingRows,
})

function relative(date: number, now: number) {
  const seconds = Math.max(0, (now - date) / 1000)
  const format = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' })
  for (const [unit, length] of [
    ['year', 31_536_000],
    ['month', 2_592_000],
    ['day', 86_400],
    ['hour', 3600],
    ['minute', 60],
    ['second', 1],
  ] as const) {
    if (seconds >= length) {
      return format.format(-Math.floor(seconds / length), unit)
    }
  }
  return format.format(0, 'second')
}

function ServerBadge({ name }: { name: string }) {
  return (
    <Badge
      variant="outline"
      className="mono-label chip max-w-full whitespace-normal [overflow-wrap:anywhere]"
    >
      {name}
    </Badge>
  )
}

function Access({ app, servers }: { app: ConnectedApp; servers: UpstreamView[] }) {
  const { target, clientId } = app
  const client = useQueryClient()
  const [manageOpen, setManageOpen] = useState(false)
  const toggleItems = useToggleAppItems(clientId)
  const format = new Intl.NumberFormat(getLocale())
  const update = useMutation({
    mutationFn: async (upstreamIds: string[]) =>
      unwrap(await updateAppServers({ data: { clientId, upstreamIds } })),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: appKeys.all })
      toast.success(m.common_saved())
    },
    onError: showError,
  })
  const selected =
    target.kind === 'single'
      ? servers.filter((server) => server.slug === target.slug)
      : servers.filter((server) => target.upstreamIds.includes(server.id))
  const offCount = selected.reduce(
    (sum, server) => sum + countDisabledItems(app.disabledItems[server.id]),
    0,
  )
  const manageButton = selected.length > 0 && (
    <>
      <Button size="sm" variant="ghost" onClick={() => setManageOpen(true)}>
        <SlidersHorizontal />
        {m.app_items_manage()}
        {offCount > 0 && (
          <span className="text-muted-foreground">
            ({m.app_items_off_count({ count: format.format(offCount) })})
          </span>
        )}
      </Button>
      {manageOpen && (
        <AppItemsDialog
          open={manageOpen}
          onOpenChange={setManageOpen}
          appName={app.name}
          servers={selected}
          appDisabled={app.disabledItems}
          pending={toggleItems.isPending}
          onToggle={(upstreamId, kind, items, enabled) =>
            toggleItems.mutate({ upstreamId, kind, items, enabled })
          }
        />
      )}
    </>
  )
  if (target.kind === 'single') {
    return (
      <>
        <ServerBadge
          name={servers.find((server) => server.slug === target.slug)?.name ?? target.slug}
        />
        {manageButton}
      </>
    )
  }
  const enabled = selected.filter((server) => server.enabled).map((server) => server.id)
  return (
    <>
      {selected.map((server) => (
        <ServerBadge key={server.id} name={server.name} />
      ))}
      <Popover>
        <PopoverTrigger asChild>
          <Button size="sm" variant="ghost" disabled={update.isPending}>
            {update.isPending ? <Spinner /> : <Pencil />}
            {m.apps_change()}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="grid max-h-72 max-w-[90vw] gap-4 overflow-y-auto">
          {!servers.length && <p className="text-sm">{m.servers_empty()}</p>}
          {servers.map((server) => {
            const checked = enabled.includes(server.id)
            return (
              <Label key={server.id} className="leading-snug [overflow-wrap:anywhere]">
                <Checkbox
                  checked={checked}
                  disabled={
                    !server.enabled || update.isPending || (checked && enabled.length === 1)
                  }
                  onCheckedChange={(value) =>
                    update.mutate(
                      value ? [...enabled, server.id] : enabled.filter((id) => id !== server.id),
                    )
                  }
                />
                {server.name}
                {!server.enabled && (
                  <span className="text-muted-foreground">{m.servers_off()}</span>
                )}
              </Label>
            )
          })}
        </PopoverContent>
      </Popover>
      {manageButton}
    </>
  )
}

function AppRow({
  app,
  servers,
  now,
}: {
  app: ConnectedApp
  servers: UpstreamView[]
  now: number
}) {
  const [confirm, setConfirm] = useState(false)
  const client = useQueryClient()
  const disconnect = useMutation({
    mutationFn: async () => unwrap(await disconnectApp({ data: { clientId: app.clientId } })),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: appKeys.all })
      setConfirm(false)
      toast.success(m.apps_disconnected())
    },
    onError: showError,
  })
  return (
    <div
      data-kind={app.target.kind}
      className="panel app-row grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-4 p-5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:p-6"
    >
      <Initial name={app.name} url={app.iconUrl} />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <h2 className="display text-2xl">{app.name}</h2>
        <p className="mono-label large mt-2 text-muted-foreground">
          {m.apps_meta({
            connected: m.apps_connected({ date: relative(app.connectedAt, now) }),
            usage:
              app.lastUsedAt === null
                ? m.apps_unused()
                : m.apps_last_used({ date: relative(app.lastUsedAt, now) }),
          })}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Access app={app} servers={servers} />
        </div>
      </div>
      <Button
        variant="ghost"
        className="text-destructive hover:text-destructive max-sm:col-span-full max-sm:w-full"
        onClick={() => setConfirm(true)}
      >
        {m.apps_disconnect()}
      </Button>
      {confirm && (
        <Confirm
          title={m.apps_disconnect_title({ app: app.name })}
          description={m.apps_disconnect_help()}
          action={m.apps_disconnect()}
          pending={disconnect.isPending}
          onConfirm={() => disconnect.mutate()}
          onClose={() => setConfirm(false)}
        />
      )}
    </div>
  )
}

function Apps() {
  const { status } = Route.useRouteContext()
  const { now } = Route.useLoaderData()
  const { data: apps } = useSuspenseQuery(appsQuery)
  const { data: servers } = useSuspenseQuery(upstreamQuery)
  return (
    <>
      <PageHeader number="02" title={m.nav_apps()} description={m.apps_description()} />
      {apps.length ? (
        <div className="grid gap-5">
          {apps.map((app) => (
            <AppRow key={app.clientId} app={app} servers={servers} now={now} />
          ))}
        </div>
      ) : (
        <Card className="items-center gap-4 px-5 py-12 text-center">
          <h2 className="display text-4xl">{m.apps_nothing()}</h2>
          <p className="text-muted-foreground">{m.apps_paste()}</p>
          <div className="w-full max-w-lg text-start">
            <ConnectionTicket origin={status.origin} />
          </div>
        </Card>
      )}
    </>
  )
}
