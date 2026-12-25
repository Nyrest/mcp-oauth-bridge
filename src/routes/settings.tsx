import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Ellipsis, KeyRound, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import {
  Confirm,
  ErrorScreen,
  Field,
  LoadingRows,
  PageHeader,
  PendingButton,
} from '@/components/common'
import { CallLogSettings } from '@/components/call-settings'
import { usePasswordCheck } from '@/components/password'
import { LanguagePicker, ThemePicker } from '@/components/preferences'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { authClient } from '@/lib/auth-client'
import * as m from '@/paraglide/messages.js'
import { getLocale } from '@/paraglide/runtime.js'
import { accountKeys, passkeysQuery, profileQuery } from '@/queries/account'
import { callSettingsQuery, callUsageQuery } from '@/queries/calls'

export const Route = createFileRoute('/settings')({
  loader: async ({ context }) => {
    if (context.status.signedIn) {
      await Promise.all([
        context.queryClient.ensureQueryData(passkeysQuery),
        context.queryClient.ensureQueryData(callSettingsQuery),
        context.queryClient.ensureQueryData(callUsageQuery),
      ])
    }
  },
  component: Settings,
  pendingComponent: LoadingRows,
  errorComponent: ErrorScreen,
})

function useAccountAction(
  action: () => Promise<{ error: unknown }>,
  success: string,
  failure: string,
  done?: () => void,
) {
  const client = useQueryClient()
  return useMutation({
    gcTime: 0,
    mutationFn: async () => {
      const result = await action()
      if (result.error) {
        throw new Error()
      }
    },
    onError: () => {
      toast.error(failure)
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: accountKeys.all })
      toast.success(success)
      done?.()
    },
  })
}

function Section({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

function Profile() {
  const { data } = useSuspenseQuery(profileQuery)
  const [name, setName] = useState(data.name)
  const save = useAccountAction(
    () => authClient.updateUser({ name: name.trim() }),
    m.common_saved(),
    m.errors_invalid_input(),
  )
  return (
    <Section title={m.settings_profile()}>
      <form
        method="post"
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault()
          save.mutate()
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={m.common_name()}
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={200}
            autoComplete="name"
          />
          <dl className="space-y-2 text-sm">
            <dt className="profile-label">{m.common_email()}</dt>
            <dd className="text-muted-foreground [overflow-wrap:anywhere] sm:py-2">{data.email}</dd>
          </dl>
        </div>
        <PendingButton
          className="justify-self-start"
          pending={save.isPending}
          disabled={!name.trim()}
        >
          {m.common_save()}
        </PendingButton>
      </form>
    </Section>
  )
}

function Password() {
  const form = useRef<HTMLFormElement>(null)
  const password = usePasswordCheck(m.settings_new_password())
  const change = useAccountAction(
    () => {
      const data = new FormData(form.current ?? undefined)
      return authClient.changePassword({
        currentPassword: String(data.get('current')),
        newPassword: String(data.get('password')),
      })
    },
    m.settings_password_changed(),
    m.errors_current_password(),
    () => form.current?.reset(),
  )
  return (
    <Section title={m.common_password()}>
      <form
        method="post"
        ref={form}
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault()
          if (password.valid(new FormData(event.currentTarget))) {
            change.mutate()
          }
        }}
      >
        <div className="grid gap-4 md:grid-cols-3">
          <Field
            label={m.settings_current_password()}
            type="password"
            name="current"
            autoComplete="current-password"
            required
          />
          {password.fields}
        </div>
        <PendingButton className="justify-self-start" pending={change.isPending}>
          {m.settings_change_password()}
        </PendingButton>
      </form>
    </Section>
  )
}

function PasskeyRow({ item }: { item: { id: string; name?: string | null; createdAt: number } }) {
  const name = item.name || m.settings_passkey()
  const [dialog, setDialog] = useState<'rename' | 'remove' | null>(null)
  const [draft, setDraft] = useState(name)
  const close = () => setDialog(null)
  function openRename() {
    setDraft(name)
    setDialog('rename')
  }
  const rename = useAccountAction(
    () => authClient.passkey.updatePasskey({ id: item.id, name: draft.trim() }),
    m.common_saved(),
    m.errors_passkey(),
    close,
  )
  const remove = useAccountAction(
    () => authClient.passkey.deletePasskey({ id: item.id }),
    m.settings_passkey_removed(),
    m.errors_passkey(),
    close,
  )
  const date = new Intl.DateTimeFormat(getLocale(), {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(item.createdAt)
  return (
    <li className="flex items-center justify-between gap-3 py-3">
      <div className="flex min-w-0 items-center gap-3 text-sm">
        <KeyRound className="size-4 shrink-0 text-muted-foreground" />
        <div className="[overflow-wrap:anywhere]">
          <p className="font-medium">{name}</p>
          <p className="mono-label mt-1 text-muted-foreground">
            {m.settings_passkey_date({ date })}
          </p>
        </div>
      </div>
      <div className="hidden shrink-0 gap-2 sm:flex">
        <Button variant="ghost" size="sm" onClick={openRename}>
          {m.settings_passkey_rename()}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-destructive hover:text-destructive"
          onClick={() => setDialog('remove')}
        >
          {m.common_remove()}
        </Button>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="shrink-0 sm:hidden"
            aria-label={m.common_actions({ name })}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={openRename}>{m.settings_passkey_rename()}</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => setDialog('remove')}>
            {m.common_remove()}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog === 'remove' && (
        <Confirm
          title={m.settings_passkey_remove_title({ name })}
          description={m.settings_passkey_remove_help()}
          action={m.common_remove()}
          pending={remove.isPending}
          onClose={close}
          onConfirm={() => remove.mutate()}
        />
      )}
      {dialog === 'rename' && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !rename.isPending) {
              close()
            }
          }}
        >
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>{m.settings_passkey_rename_title()}</DialogTitle>
            <form
              method="post"
              className="grid gap-5"
              onSubmit={(event) => {
                event.preventDefault()
                rename.mutate()
              }}
            >
              <Field
                label={m.settings_passkey_name()}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                required
              />
              <DialogFooter>
                <Button type="button" variant="outline" disabled={rename.isPending} onClick={close}>
                  {m.common_cancel()}
                </Button>
                <PendingButton disabled={!draft.trim()} pending={rename.isPending}>
                  {m.common_save()}
                </PendingButton>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </li>
  )
}

function Passkeys() {
  const { data } = useSuspenseQuery(passkeysQuery)
  const add = useAccountAction(
    () => authClient.passkey.addPasskey(),
    m.settings_passkey_added(),
    m.errors_passkey(),
  )
  return (
    <Section title={m.settings_passkeys()} description={m.settings_passkeys_help()}>
      <div className="space-y-4">
        {data.length ? (
          <ul className="divide-y">
            {data.map((item) => (
              <PasskeyRow item={item} key={item.id} />
            ))}
          </ul>
        ) : (
          <div>
            <p>{m.settings_no_passkeys()}</p>
            <p className="hint">{m.settings_passkey_benefit()}</p>
          </div>
        )}
        <PendingButton variant="outline" pending={add.isPending} onClick={() => add.mutate()}>
          <Plus />
          {m.settings_passkey_add()}
        </PendingButton>
      </div>
    </Section>
  )
}

const sections = [
  ['profile', m.settings_profile],
  ['password', m.common_password],
  ['passkeys', m.settings_passkeys],
  ['activity', m.nav_activity],
  ['appearance', m.settings_appearance],
] as const
function SettingsIndex() {
  const [active, setActive] = useState<string>('profile')
  useEffect(() => {
    const items = sections.map(([id]) => document.getElementById(id))
    function sync() {
      const reachedEnd =
        window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2
      // Several anchors can share the last scroll position on taller screens.
      const target = items.find((item) => item && '#' + item.id === window.location.hash)
      if (reachedEnd && target && target.getBoundingClientRect().top >= 90) {
        setActive(target.id)
        return
      }
      const current = items.findLast((item) => item && item.getBoundingClientRect().top <= 130)
      setActive(reachedEnd && window.scrollY > 0 ? 'appearance' : (current?.id ?? 'profile'))
    }
    sync()
    window.addEventListener('scroll', sync, { passive: true })
    window.addEventListener('resize', sync)
    window.addEventListener('hashchange', sync)
    return () => {
      window.removeEventListener('scroll', sync)
      window.removeEventListener('resize', sync)
      window.removeEventListener('hashchange', sync)
    }
  }, [])
  return (
    <nav className="sticky top-24 hidden self-start lg:block" aria-label={m.nav_settings()}>
      {sections.map(([id, label]) => (
        <a
          key={id}
          href={'#' + id}
          aria-current={active === id ? 'location' : undefined}
          className="mono-label large under flex min-h-11 items-center gap-3"
        >
          <span className={active === id ? 'size-3 border border-frame bg-signal' : 'size-3'} />
          {label()}
        </a>
      ))}
    </nav>
  )
}
function Settings() {
  return (
    <>
      <PageHeader number="04" title={m.nav_settings()} description={m.settings_description()} />
      <div className="grid gap-6 lg:grid-cols-[1fr_3fr]">
        <SettingsIndex />
        <div className="min-w-0 space-y-6 [&>section]:scroll-mt-24">
          <section id="profile">
            <Profile />
          </section>
          <section id="password">
            <Password />
          </section>
          <section id="passkeys">
            <Passkeys />
          </section>
          <section id="activity">
            <Section title={m.nav_activity()} description={m.call_log_help()}>
              <CallLogSettings />
            </Section>
          </section>
          <section id="appearance">
            <Section title={m.settings_appearance()}>
              <div className="grid gap-6">
                <div className="grid gap-3">
                  <span className="mono-label">{m.common_theme()}</span>
                  <ThemePicker />
                </div>
                <div className="grid gap-2">
                  <span className="mono-label">{m.common_language()}</span>
                  <LanguagePicker />
                </div>
              </div>
            </Section>
          </section>
        </div>
      </div>
    </>
  )
}
