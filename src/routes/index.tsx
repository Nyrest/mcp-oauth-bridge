import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import { ErrorScreen, LoadingModules, PageHeader, Spinner } from '@/components/common'
import { ServerMenu, ServerSwitch, SignInButton, TokenButton } from '@/components/server-actions'
import { SignalCard, Readout, StatusChip, statusOf } from '@/components/signal'
import { Button } from '@/components/ui/button'
import * as m from '@/paraglide/messages.js'
import { upstreamQuery } from '@/queries/bridge'
import { useTestServer } from '@/queries/servers'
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

function ServerModule({ server, index }: { server: UpstreamView; index: number }) {
  const test = useTestServer(() => ({ id: server.id }))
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
          <ServerSwitch server={server} />
          <ServerMenu
            server={server}
            test={{ run: () => test.mutate(), pending: test.isPending }}
          />
        </div>
      </div>
      <h2 className="display mt-2 min-w-0 text-[28px]">
        <Link
          to="/servers/$slug"
          params={{ slug: server.slug }}
          className="block w-full truncate py-1 after:absolute after:inset-0"
          title={server.name}
        >
          {server.name}
        </Link>
      </h2>
      <p
        className="mb-5 truncate font-mono text-[13px] text-muted-foreground"
        title={server.mcpUrl}
      >
        /mcp/{server.slug}
      </p>
      <div className="mt-auto">
        {status === 'token' ? (
          <TokenButton server={server} />
        ) : status === 'signin' ? (
          <SignInButton server={server} />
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
    </article>
  )
}

/** Tells the owner how signing in to a server went, then opens that server. */
function useSignInReturn(servers: UpstreamView[]) {
  const { signin, server: id } = Route.useSearch()
  const navigate = Route.useNavigate()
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
      } else if (signin === 'canceled') {
        toast.message(m.servers_sign_in_canceled())
      } else if (signin === 'failed') {
        toast.error(m.servers_sign_in_failed())
      }
      void (server
        ? navigate({ to: '/servers/$slug', params: { slug: server.slug }, search: {}, replace: true })
        : navigate({ search: {}, replace: true }))
    })
  }, [signin, id, servers, navigate])
}

function Servers() {
  const { status } = Route.useRouteContext()
  const { data: servers } = useSuspenseQuery(upstreamQuery)
  useSignInReturn(servers)
  const add = (
    <Button className="sm:shrink-0" asChild>
      <Link to="/add">
        <Plus />
        {m.servers_add()}
      </Link>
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
          <ServerModule key={server.id} server={server} index={index} />
        ))}
        {servers.length ? (
          <Link
            to="/add"
            className="display module grid min-h-[196px] place-content-center justify-items-center gap-4 border-2 border-dashed border-frame p-5 text-[28px] hover:bg-signal hover:text-on-signal"
            style={{ animationDelay: servers.length * 30 + 'ms' }}
          >
            <Plus className="size-12" strokeWidth={2.5} />
            {m.servers_plug()}
          </Link>
        ) : (
          <div className="col-span-full grid min-h-[280px] place-content-center justify-items-center gap-4 border-2 border-dashed border-frame p-5 text-center">
            <h2 className="display text-4xl">{m.servers_nothing()}</h2>
            <p className="text-muted-foreground">{m.servers_empty_help()}</p>
            {add}
          </div>
        )}
      </div>
    </>
  )
}
