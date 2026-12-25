import { ArrowLeft, Loader2 } from 'lucide-react'
import { useId } from 'react'
import { Link, useHydrated } from '@tanstack/react-router'
import type { ComponentProps, ReactNode } from 'react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Logo, Mark } from './brand'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import * as m from '@/paraglide/messages.js'
import { message } from '@/queries/bridge'
import { LanguagePicker, ThemeMenu } from './preferences'

export function showError(error: unknown) {
  toast.error(message(error))
}

export function Initial({
  name,
  url,
  person = false,
}: {
  name: string
  url?: string | null
  person?: boolean
}) {
  return (
    <Avatar className={person ? 'person' : 'app-initial'}>
      {url?.startsWith('https://') && <AvatarImage src={url} alt="" referrerPolicy="no-referrer" />}
      <AvatarFallback>{Array.from(name.trim())[0]?.toUpperCase()}</AvatarFallback>
    </Avatar>
  )
}

export function Spinner() {
  return <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
}

export function PendingButton({
  pending,
  children,
  disabled,
  ...props
}: ComponentProps<typeof Button> & { pending: boolean }) {
  // Prevent native submission until the form's submit handler is attached.
  const mounted = useHydrated()
  return (
    <Button {...props} disabled={!mounted || disabled || pending} aria-busy={pending}>
      {pending && <Spinner />}
      {children}
    </Button>
  )
}

export function Field({
  label,
  error,
  help,
  ...props
}: ComponentProps<typeof Input> & { label: string; error?: string; help?: ReactNode }) {
  const id = useId()
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        {...props}
        id={id}
        aria-invalid={!!error}
        aria-describedby={error || help ? id + '-hint' : undefined}
      />
      {(help || error) && (
        <div id={id + '-hint'} className="hint [overflow-wrap:anywhere]">
          {help}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

export function Confirm({
  title,
  description,
  action,
  pending,
  onConfirm,
  onClose,
}: {
  title: string
  description: string
  action: string
  pending: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) {
          onClose()
        }
      }}
    >
      <AlertDialogContent className="[overflow-wrap:anywhere]">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{m.common_cancel()}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault()
              onConfirm()
            }}
          >
            {pending && <Spinner />}
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function PageHeader({
  title,
  description,
  number,
  children,
}: {
  title: string
  description: string
  number: string
  children?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="mono-label large text-muted-foreground">
          {m.common_eyebrow({ number, title })}
        </p>
        <h1 className="display page-title mt-3" tabIndex={-1}>
          {title}
        </h1>
        <p className="mt-3 text-muted-foreground">{description}</p>
      </div>
      {children}
    </div>
  )
}

export function BackLink() {
  return (
    <Link
      to="/"
      className="mono-label large under inline-flex min-h-11 items-center gap-2 text-muted-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden />
      {m.nav_servers()}
    </Link>
  )
}
export function LoadingRows() {
  return (
    <div className="grid gap-5" aria-busy>
      {[1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-36 border-2 border-frame" />
      ))}
    </div>
  )
}
export function LoadingModules() {
  return (
    <div className="space-y-8" aria-busy>
      <Skeleton className="h-72 border-2 border-frame" />
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-52 border-2 border-frame" />
        ))}
      </div>
    </div>
  )
}

function CableDrawing({ app }: { app?: { name: string; url: string | null } }) {
  return app ? (
    <div className="mt-6 flex items-center lg:mt-0" aria-hidden>
      <Initial name={app.name} url={app.url} />
      <svg className="min-w-0 flex-1" viewBox="0 0 400 90" fill="none">
        <path
          d="M0 45 C110 45 70 4 135 4 S235 86 289 86 S327 45 400 45"
          stroke="var(--signal)"
          strokeWidth="4"
          strokeDasharray="10 4"
          className="flow"
        />
      </svg>
      <Mark size={48} />
    </div>
  ) : (
    <svg className="standalone-cable" aria-hidden viewBox="0 0 720 180" fill="none">
      {[0, 1, 2].map((i) => (
        <path
          key={i}
          transform={'translate(0 ' + i * 19 + ')'}
          d="M-12 22 H130 C228 22 201 137 300 137 H417 C510 137 493 2 586 2 H735"
          stroke="var(--signal)"
          strokeWidth="3"
          strokeDasharray={i === 1 ? '16 12' : undefined}
          className={i === 1 ? 'flow' : ''}
        />
      ))}
    </svg>
  )
}

type Intro = 'setup' | 'signin' | 'consent' | 'finish'
function Headline({ intro, name }: { intro: Intro; name: string }) {
  const word = '\u0000'
  const [headline, highlight] = {
    setup: [m.setup_headline({ word }), m.setup_highlight()],
    signin: [m.sign_in_headline({ word }), m.sign_in_highlight()],
    consent: [m.consent_headline({ app: name, word }), m.consent_highlight()],
    finish: [m.finish_setup_headline({ word }), m.finish_setup_highlight()],
  }[intro]
  const [start, end] = headline.split(word)
  const punctuation = end.match(/^\p{P}+/u)?.[0] ?? ''
  return (
    <p className="display headline">
      {start}
      <span className="whitespace-nowrap">
        <mark>{highlight}</mark>
        {punctuation}
      </span>
      {end.slice(punctuation.length)}
    </p>
  )
}

export function Standalone({
  title,
  children,
  intro = 'setup',
  app,
  description,
}: {
  title: string
  children: ReactNode
  intro?: Intro
  app?: { name: string; url: string | null }
  description?: string
}) {
  return (
    <main className="grid min-h-dvh grid-rows-[auto_auto_1fr] lg:grid-cols-2 lg:grid-rows-[auto_1fr]">
      <header className="standalone-controls flex min-w-0 items-center justify-end gap-1 ps-6 pe-3 pt-4 lg:col-start-2 lg:gap-2 lg:px-10 lg:py-6">
        <div className="me-auto lg:hidden">
          <Logo />
        </div>
        <LanguagePicker compact />
        <ThemeMenu />
      </header>
      <div className="intro relative flex min-w-0 flex-col justify-between gap-8 overflow-hidden p-6 lg:sticky lg:top-0 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:h-dvh lg:gap-0 lg:p-[5vw]">
        <div className="hidden lg:block">
          <Logo />
        </div>
        <Headline intro={intro} name={app?.name ?? ''} />
        <div>
          <CableDrawing app={app} />
          <p className="mono-label large mt-8 hidden lg:block">{m.servers_connect()}</p>
        </div>
      </div>
      <section className="flex min-w-0 flex-col bg-paper px-5 pt-6 pb-10 sm:px-10 lg:pt-0 lg:pb-20">
        <div className="mx-auto mb-auto w-full max-w-sm [overflow-wrap:anywhere] lg:mt-auto">
          <h1
            className={`display mb-5 text-[34px] lg:text-[42px] ${intro === 'signin' ? 'max-lg:sr-only' : ''}`}
          >
            {title}
          </h1>
          {description && <p className="mb-6 text-muted-foreground">{description}</p>}
          {children}
        </div>
      </section>
    </main>
  )
}
export function FinishSetup() {
  return (
    <Standalone intro="finish" title={m.finish_setup_title()} description={m.finish_setup_body()}>
      <ol className="mb-6 divide-y border-y">
        {[m.finish_setup_open(), m.finish_setup_settings(), m.finish_setup_secret()].map(
          (step, i) => (
            <li key={i} className="flex items-center gap-5 py-4">
              <span className="shrink-0 font-mono text-[32px] leading-none font-bold">
                {String(i + 1).padStart(2, '0')}
              </span>
              {step}
            </li>
          ),
        )}
      </ol>
      <Button className="w-full" onClick={() => window.location.reload()}>
        {m.common_reload()}
      </Button>
    </Standalone>
  )
}
export function ErrorScreen({ error }: { error?: unknown }) {
  return (
    <Standalone title={error ? message(error) : m.errors_not_found()}>
      <Button className="w-full" asChild>
        <a href="/">{m.nav_servers()}</a>
      </Button>
    </Standalone>
  )
}
