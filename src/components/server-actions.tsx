import { useMutation } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { Check, Copy, Ellipsis, LogIn, Settings, Trash2, Unplug } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Switch } from '@/components/ui/switch'
import * as m from '@/paraglide/messages.js'
import { unwrap } from '@/queries/bridge'
import { useRefreshServers, useServerSignIn, useToggle } from '@/queries/servers'
import { deleteUpstream } from '@/server/fns/upstreams'
import type { UpstreamView } from '@/server/types'
import { Confirm, showError, Spinner } from './common'
import { statusOf, useCopy } from './signal'

export function ServerSwitch({ server }: { server: UpstreamView }) {
  const toggle = useToggle(server)
  return (
    <>
      {toggle.isPending && <Spinner />}
      <Switch
        className="z-10"
        checked={server.enabled}
        aria-label={m.servers_toggle({ name: server.name })}
        disabled={toggle.isPending}
        onCheckedChange={(value) => toggle.mutate(value)}
      />
    </>
  )
}

/** Signs in to a server, or opens its settings when it needs the owner's app details first. */
export function useSignIn(server: UpstreamView) {
  const navigate = useNavigate()
  return useServerSignIn(server, () => {
    void navigate({
      to: '/servers/$slug',
      params: { slug: server.slug },
      search: { tab: 'settings', focus: 'app' },
    })
  })
}

export function SignInButton({ server }: { server: UpstreamView }) {
  const signIn = useSignIn(server)
  return (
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
  )
}

export function TokenButton({ server }: { server: UpstreamView }) {
  return (
    <Button className="relative z-10 bg-warn px-2 text-on-signal" variant="ghost" asChild>
      <Link
        to="/servers/$slug"
        params={{ slug: server.slug }}
        search={{ tab: 'settings', focus: 'token' }}
      >
        {m.servers_reenter()}
      </Link>
    </Button>
  )
}

export function ServerMenu({
  server,
  test,
  leave,
}: {
  server: UpstreamView
  // Omit where the page has its own way to check the connection.
  test?: { run: () => void; pending: boolean }
  // Called once the server is gone, before the lists refresh.
  leave?: () => Promise<void>
}) {
  const { copy, copied } = useCopy()
  const [confirm, setConfirm] = useState(false)
  const refresh = useRefreshServers()
  const signIn = useSignIn(server)
  const remove = useMutation({
    mutationFn: async () => unwrap(await deleteUpstream({ data: { id: server.id } })),
    onSuccess: async () => {
      toast.success(m.servers_deleted())
      await leave?.()
      await refresh()
      setConfirm(false)
    },
    onError: showError,
  })
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            className="relative z-10"
            variant="ghost"
            size="icon"
            disabled={test?.pending || signIn.isPending}
            aria-label={m.common_actions({ name: server.name })}
          >
            {test?.pending ? <Spinner /> : <Ellipsis />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem asChild>
            <Link
              to="/servers/$slug"
              params={{ slug: server.slug }}
              search={{ tab: 'settings' }}
            >
              <Settings />
              {m.nav_settings()}
            </Link>
          </DropdownMenuItem>
          {server.signIn && (
            <DropdownMenuItem onSelect={() => signIn.mutate()}>
              <LogIn />
              {server.signIn.state === 'signed_out'
                ? m.server_form_access_sign_in()
                : m.servers_sign_in_again()}
            </DropdownMenuItem>
          )}
          {test && statusOf(server) !== 'signin' && (
            <DropdownMenuItem onSelect={test.run}>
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
    </>
  )
}
