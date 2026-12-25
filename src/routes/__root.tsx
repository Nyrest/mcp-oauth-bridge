import type { QueryClient } from '@tanstack/react-query'
import {
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  redirect,
  Scripts,
} from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { getCookie } from '@tanstack/react-start/server'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { ErrorScreen, FinishSetup } from '@/components/common'
import { Shell } from '@/components/shell'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ThemeContext, useMobile } from '@/lib/theme'
import type { Theme } from '@/lib/theme'
import * as m from '@/paraglide/messages.js'
import { getLocale } from '@/paraglide/runtime.js'
import { profileQuery } from '@/queries/account'
import { getAppStatus } from '@/server/fns/app'
import stylesheet from '@/styles.css?url'

const readTheme = createServerFn({ method: 'GET' }).handler((): Theme => {
  const theme = getCookie('theme')
  return theme === 'light' || theme === 'dark' ? theme : 'system'
})

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  beforeLoad: async ({ location, context }) => {
    const [theme, status] = await Promise.all([readTheme(), getAppStatus()])
    const path = location.pathname.replace(/\/+$/, '') || '/'
    const shell =
      ['/', '/add', '/import', '/apps', '/activity', '/settings'].includes(path) ||
      path.startsWith('/servers/')
    if (status.secretOk) {
      if (!status.hasOwner) {
        if (path !== '/setup') {
          redirect({ throw: true, to: '/setup', replace: true })
        }
      } else if (!status.signedIn) {
        if (path !== '/sign-in') {
          redirect({
            throw: true,
            to: '/sign-in',
            search: { redirect: path === '/setup' ? '/' : location.href },
            replace: true,
          })
        }
      } else {
        if (path === '/setup' || path === '/sign-in') {
          redirect({ throw: true, to: '/', replace: true })
        }
        if (shell) {
          await context.queryClient.ensureQueryData(profileQuery)
        }
      }
    }
    return { theme, status, shell }
  },
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: m.common_app_name() },
    ],
    links: [
      { rel: 'stylesheet', href: stylesheet },
      { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
    ],
  }),
  shellComponent: Document,
  component: Root,
  errorComponent: ErrorScreen,
  notFoundComponent: () => <ErrorScreen />,
})

const systemTheme = `if(matchMedia('(prefers-color-scheme: dark)').matches)document.documentElement.classList.add('dark')`

function Root() {
  const { status, shell } = Route.useRouteContext()
  if (!status.secretOk) {
    return <FinishSetup />
  }
  return shell ? (
    <Shell>
      <Outlet />
    </Shell>
  ) : (
    <Outlet />
  )
}

function Document({ children }: { children: ReactNode }) {
  const context = Route.useRouteContext()
  const [theme, setTheme] = useState<Theme>(context.theme ?? 'system')
  const mobile = useMobile()
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const sync = () => {
      document.documentElement.classList.toggle(
        'dark',
        theme === 'dark' || (theme === 'system' && media.matches),
      )
    }
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [theme])

  function change(value: Theme) {
    document.cookie = 'theme=' + value + '; Path=/; Max-Age=31536000; SameSite=Lax'
    setTheme(value)
  }

  return (
    <html
      lang={getLocale()}
      className={theme === 'dark' ? 'dark' : undefined}
      suppressHydrationWarning
    >
      <head>
        {theme === 'system' && <script dangerouslySetInnerHTML={{ __html: systemTheme }} />}
        <HeadContent />
      </head>
      <body>
        <ThemeContext.Provider value={{ theme, change }}>
          <TooltipProvider>{children}</TooltipProvider>
        </ThemeContext.Provider>
        <Toaster theme={theme} position={mobile ? 'top-center' : 'bottom-right'} />
        <Scripts />
      </body>
    </html>
  )
}
