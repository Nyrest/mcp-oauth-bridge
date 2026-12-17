import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { LogOut, Server, AppWindow, Settings } from 'lucide-react'

import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { authClient } from '@/lib/auth-client'
import * as m from '@/paraglide/messages.js'
import { profileQuery } from '@/queries/account'
import { Logo } from './brand'
import { Initial, showError, Spinner } from './common'
import { ThemeMenu } from './preferences'

function Nav({ mobile = false }: { mobile?: boolean }) {
  return (
    <nav
      className={
        mobile
          ? 'mobile-tabs fixed inset-x-0 bottom-0 z-30 grid grid-cols-3 border-t-2 border-frame bg-paper pb-[env(safe-area-inset-bottom)] md:hidden'
          : 'hidden border-2 border-frame md:flex'
      }
    >
      {(
        [
          ['/', m.nav_servers, Server],
          ['/apps', mobile ? m.nav_apps_short : m.nav_apps, AppWindow],
          ['/settings', m.nav_settings, Settings],
        ] as const
      ).map(([to, label, Icon]) => (
        <Link
          key={to}
          to={to}
          activeOptions={{ exact: true, includeSearch: false }}
          className={
            mobile
              ? 'mono-label group flex h-16 flex-col items-center justify-center gap-1'
              : 'mono-label large under flex min-h-11 items-center px-2 text-center lg:px-5'
          }
          activeProps={{ className: mobile ? 'active-tab' : 'bg-signal text-on-signal' }}
        >
          {mobile && (
            <span className="grid size-8 place-items-center group-[.active-tab]:bg-signal group-[.active-tab]:text-on-signal">
              <Icon className="size-5" />
            </span>
          )}
          {label()}
        </Link>
      ))}
    </nav>
  )
}

export function Shell({ children }: { children: ReactNode }) {
  const { data: owner } = useSuspenseQuery(profileQuery)
  const client = useQueryClient()
  const logout = useMutation({
    mutationFn: async () => {
      const result = await authClient.signOut()
      if (result.error) {
        throw new Error()
      }
    },
    onSuccess: () => {
      client.clear()
      toast.success(m.nav_signed_out())
      window.location.replace('/sign-in')
    },
    onError: showError,
  })
  const identity = (
    <div className="max-w-64 text-sm [overflow-wrap:anywhere]">
      <p className="font-medium">{owner.name}</p>
      <p className="font-normal text-muted-foreground">{owner.email}</p>
    </div>
  )
  const signOut = (
    <>
      {logout.isPending ? <Spinner /> : <LogOut />}
      {m.nav_sign_out()}
    </>
  )
  return (
    <>
      <header className="sticky top-0 z-30 border-b-2 border-frame bg-paper">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-4 md:grid md:h-16 md:grid-cols-[1fr_auto_1fr] md:px-8">
          <Link className="flex min-h-11 items-center justify-self-start" to="/">
            <Logo />
          </Link>
          <Nav />
          <div className="flex items-center justify-self-end gap-2">
            <div className="hidden md:block">
              <ThemeMenu />
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon" variant="ghost" aria-label={m.nav_account()}>
                  <Initial name={owner.name} person />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>{identity}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={logout.isPending}
                  onSelect={(e) => {
                    e.preventDefault()
                    logout.mutate()
                  }}
                >
                  {signOut}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl space-y-8 px-4 py-8 pb-[calc(7rem+env(safe-area-inset-bottom))] md:px-8 md:py-14">
        {children}
      </main>
      <Nav mobile />
    </>
  )
}
