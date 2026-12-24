import { useMutation, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Check, Copy, Ellipsis, LogIn, Pencil, Plus, Trash2, Unplug } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import {
  Confirm,
  ErrorScreen,
  LoadingModules,
  PageHeader,
  showError,
  Spinner,
} from '@/components/common'
import { ServerForm } from '@/components/server-form'
import type { FormFocus } from '@/components/server-form'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { SignalCard, Readout, StatusChip, statusOf, useCopy } from '@/components/signal'
import { Switch } from '@/components/ui/switch'
import * as m from '@/paraglide/messages.js'
import { unwrap, upstreamQuery } from '@/queries/bridge'
import {
  useRefreshServers,
  useServerSignIn,
  useTestServer,
  useToggle,
} from '@/queries/servers'
import { deleteUpstream } from '@/server/fns/upstreams'
import type { UpstreamView } from '@/server/types'

// Set by the server when the owner comes back from a server's own sign-in page.
const signInReturn = z.object({
  signin: z.enum(['done', 'canceled', 'failed']).optional().catch(undefined),
  server: z.string().optional().catch(undefined),
})

export const Route = createFileRoute('/')({
  validateSearch: signInReturn,
  loader: async ({ context }) => {
    if (context.status.signedIn) {
      await context.queryClient.ensureQueryData(upstreamQuery)
    }
  },
  component: Servers,
  errorComponent: ErrorScreen,
  pendingComponent: LoadingModules,
})

function ServerModule({
  server,
  edit,
  index,
}: {
  server: UpstreamView
  edit: (opener: HTMLButtonElement | null, focus?: FormFocus) => void
  index: number
}) {
  const { copy, copied } = useCopy()
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const [confirm, setConfirm] = useState(false)
  const refresh = useRefreshServers()
  const toggle = useToggle(server)
  const test = useTestServer(() => ({ id: server.id }))
  const signIn = useServerSignIn(server, () => edit(menuTrigger.current, 'app'))
  const remove = useMutation({
    mutationFn: async () => unwrap(await deleteUpstream({ data: { id: server.id } })),
    onSuccess: async () => {
      await refresh()
      setConfirm(false)
      toast.success(m.servers_deleted())
    },
    onError: showError,
  })

  const status = statusOf(server)
  return (
    <article
      className="panel module relative flex min-h-[196px] flex-col p-5"
      data-state={status}
      style={{ animationDelay: index * 30 + 'ms' }}
    >
      <div className="flex items-center gap-3">
        <StatusChip server={server} />
        <div className="ms-auto flex shrink-0 items-center gap-2">
          {toggle.isPending && <Spinner />}
          <Switch
            className="z-10"
            checked={server.enabled}
            aria-label={m.servers_toggle({ name: server.name })}
            disabled={toggle.isPending}
            onCheckedChange={(value) => toggle.mutate(value)}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={menuTrigger}
                className="relative z-10"
                variant="ghost"
                size="icon"
                disabled={test.isPending || signIn.isPending}
                aria-label={m.common_actions({ name: server.name })}
              >
                {test.isPending ? <Spinner /> : <Ellipsis />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => edit(menuTrigger.current)}>
                <Pencil />
                {m.servers_edit()}
              </DropdownMenuItem>
              {server.signIn && (
                <DropdownMenuItem onSelect={() => signIn.mutate()}>
                  <LogIn />
                  {server.signIn.state === 'signed_out'
                    ? m.server_form_access_sign_in()
                    : m.servers_sign_in_again()}
                </DropdownMenuItem>
              )}
              {status !== 'signin' && (
                <DropdownMenuItem onSelect={() => test.mutate()}>
                  <Unplug />
                  {m.servers_test()}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault()
                  void copy(server.mcpUrl)
                }}
              >
                {copied ? <Check /> : <Copy />}
                {copied ? m.common_copied() : m.servers_copy()}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setConfirm(true)}>
                <Trash2 />
                {m.servers_delete()}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <h2 className="display mt-2 min-w-0 text-[28px]">
        <button
          type="button"
          onClick={(event) => edit(event.currentTarget)}
          className="block w-full truncate py-1 text-start after:absolute after:inset-0"
          title={server.name}
        >
          {server.name}
        </button>
      </h2>
      <p
        className="mb-5 truncate font-mono text-[13px] text-muted-foreground"
        title={server.mcpUrl}
      >
        /mcp/{server.slug}
      </p>
      <div className="mt-auto">
        {status === 'token' ? (
          <Button
            className="relative z-10 bg-warn px-2 text-on-signal"
            variant="ghost"
            onClick={(event) => edit(event.currentTarget, 'token')}
          >
            {m.servers_reenter()}
          </Button>
        ) : status === 'signin' ? (
          <Button
            className="relative z-10 bg-warn px-2 text-on-signal"
            variant="ghost"
            disabled={signIn.isPending}
            aria-busy={signIn.isPending}
            onClick={() => signIn.mutate()}
          >
            {signIn.isPending && <Spinner />}
            {m.servers_sign_in_action()}
          </Button>
        ) : status === 'unknown' ||
          status === 'error' ||
          (!server.lastCheckedAt && !server.counts) ? (
          <Button
            className="relative z-10 px-0"
            disabled={test.isPending}
            variant="ghost"
            onClick={() => test.mutate()}
          >
            {test.isPending && <Spinner />}
            {m.servers_test_action()}
          </Button>
        ) : (
          <Readout counts={server.counts} />
        )}
      </div>
      {confirm && (
        <Confirm
          title={m.servers_delete_title({ name: server.name })}
          description={m.servers_delete_help()}
          action={m.servers_delete()}
          pending={remove.isPending}
          onConfirm={() => remove.mutate()}
          onClose={() => setConfirm(false)}
        />
      )}
    </article>
  )
}

/** Tells the owner how signing in to a server went, then checks the connection. */
function useSignInReturn(servers: UpstreamView[]) {
  const { signin, server: id } = Route.useSearch()
  const navigate = Route.useNavigate()
  const { mutate: check } = useTestServer(() => ({ id: id ?? '' }))
  const handled = useRef(false)
  useEffect(() => {
    if (!signin) {
      handled.current = false
      return
    }
    if (handled.current) {
      return
    }
    handled.current = true
    // The toaster mounts after this page on a fresh load.
    setTimeout(() => {
      const server = servers.find((row) => row.id === id)
      if (signin === 'done' && server) {
        toast.success(m.servers_sign_in_done({ name: server.name }))
        check(server.id)
      } else if (signin === 'canceled') {
        toast.message(m.servers_sign_in_canceled())
      } else if (signin === 'failed') {
        toast.error(m.servers_sign_in_failed())
      }
      void navigate({ search: {}, replace: true })
    })
  }, [signin, id, servers, check, navigate])
}

function Servers() {
  const { status } = Route.useRouteContext()
  const { data: servers } = useSuspenseQuery(upstreamQuery)
  useSignInReturn(servers)
  const [editing, setEditing] = useState<{
    opener: HTMLButtonElement | null
    server?: UpstreamView
    focus?: FormFocus
  } | null>(null)
  const add = (
    <Button
      onClick={(event) => setEditing({ opener: event.currentTarget })}
      className="sm:shrink-0"
    >
      <Plus />
      {m.servers_add()}
    </Button>
  )
  return (
    <>
      <PageHeader number="01" title={m.nav_servers()} description={m.servers_description()}>
        {add}
      </PageHeader>
      <SignalCard origin={status.origin} servers={servers} />
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {servers.map((server, index) => (
          <ServerModule
            key={server.id}
            server={server}
            index={index}
            edit={(opener, focus) => setEditing({ opener, server, focus })}
          />
        ))}
        {servers.length ? (
          <button
            type="button"
            className="display module grid min-h-[196px] place-content-center justify-items-center gap-4 border-2 border-dashed border-frame p-5 text-[28px] hover:bg-signal hover:text-on-signal"
            style={{ animationDelay: servers.length * 30 + 'ms' }}
            onClick={(event) => setEditing({ opener: event.currentTarget })}
          >
            <Plus className="size-12" strokeWidth={2.5} />
            {m.servers_plug()}
          </button>
        ) : (
          <div className="col-span-full grid min-h-[280px] place-content-center justify-items-center gap-4 border-2 border-dashed border-frame p-5 text-center">
            <h2 className="display text-4xl">{m.servers_nothing()}</h2>
            <p className="text-muted-foreground">{m.servers_empty_help()}</p>
            {add}
          </div>
        )}
      </div>
      {editing && (
        <ServerForm
          server={editing.server}
          focus={editing.focus}
          opener={editing.opener}
          origin={status.origin}
          close={() => setEditing(null)}
        />
      )}
    </>
  )
}
