import { useInfiniteQuery, useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, Link, useHydrated } from '@tanstack/react-router'
import { ChevronDown, RefreshCw } from 'lucide-react'
import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import { ErrorScreen, LoadingRows, PageHeader, Spinner } from '@/components/common'
import { CodeBlock, CopyButton, seconds } from '@/components/reply'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import * as m from '@/paraglide/messages.js'
import { getLocale } from '@/paraglide/runtime.js'
import { message } from '@/queries/bridge'
import { callDetailsQuery, callSettingsQuery, callSourcesQuery, callsQuery } from '@/queries/calls'
import type { CallOutcome, CallRecord, SavedText } from '@/server/types'

const filter = z.object({
  app: z.string().min(1).optional().catch(undefined),
  server: z.string().min(1).optional().catch(undefined),
  problems: z.literal(true).optional().catch(undefined),
})

export const Route = createFileRoute('/activity')({
  validateSearch: filter,
  loaderDeps: ({ search }) => search,
  loader: async ({ context, deps }) => {
    if (context.status.signedIn) {
      await Promise.all([
        context.queryClient.ensureInfiniteQueryData(callsQuery(deps)),
        context.queryClient.ensureQueryData(callSourcesQuery),
        context.queryClient.ensureQueryData(callSettingsQuery),
      ])
    }
  },
  component: Activity,
  errorComponent: ErrorScreen,
  pendingComponent: LoadingRows,
})

const outcomes = {
  ok: ['ok', m.activity_ok],
  error: ['error', m.activity_error],
  failed: ['error', m.activity_failed],
  canceled: ['off', m.activity_canceled],
} satisfies Record<CallOutcome, [string, () => string]>

function LogSettingsLink() {
  return (
    <Link to="/settings" hash="activity" className="under font-semibold underline">
      {m.activity_settings()}
    </Link>
  )
}

function Saved({ label, value }: { label: string; value: SavedText | null }) {
  return (
    <section className="grid min-w-0 content-start gap-2">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <h3 className="mono-label">{label}</h3>
        {value && <CopyButton text={value.text} />}
      </div>
      {value ? (
        <>
          <CodeBlock text={value.text} label={label} />
          {value.shortened && <p className="hint">{m.activity_shortened()}</p>}
        </>
      ) : (
        <p className="hint">{m.activity_nothing_saved()}</p>
      )}
    </section>
  )
}

function CallDetail({ call }: { call: CallRecord }) {
  const details = useQuery({ ...callDetailsQuery(call.id), enabled: call.hasDetails })
  if (!call.hasDetails) {
    return (
      <p className="hint">
        {m.activity_no_details()} <LogSettingsLink />
      </p>
    )
  }
  if (details.error) {
    return <p className="text-sm text-destructive">{message(details.error)}</p>
  }
  if (!details.data) {
    return <Spinner />
  }
  if (details.data.unreadable) {
    return <p className="hint">{m.activity_unreadable()}</p>
  }
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Saved label={m.activity_sent()} value={details.data.input} />
      <Saved label={m.activity_returned()} value={details.data.output} />
    </div>
  )
}

function CallRow({ call }: { call: CallRecord }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  // The server doesn't know the owner's time zone. Switch to it once the page is live.
  const time = new Intl.DateTimeFormat(getLocale(), {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: useHydrated() ? undefined : 'UTC',
  }).format(call.at)
  const [status, label] = outcomes[call.outcome]
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className="call-row"
        onClick={() => setOpen(!open)}
      >
        <span className="mono-label chip justify-self-start" data-status={status}>
          {label()}
        </span>
        <span className="grid min-w-0 gap-1 max-md:order-last max-md:col-span-full">
          <span className="font-mono text-sm font-semibold [overflow-wrap:anywhere]">
            {call.tool}
          </span>
          <span className="hint [overflow-wrap:anywhere]">
            {m.activity_who({
              app: call.app ?? m.activity_you(),
              server: call.server ?? m.activity_unknown_server(),
            })}
          </span>
        </span>
        <span className="hint flex flex-wrap justify-end gap-x-4 text-end font-mono tabular-nums md:flex-nowrap">
          <span>{seconds(call.ms)}</span>
          <time dateTime={new Date(call.at).toISOString()}>{time}</time>
        </span>
        <ChevronDown
          className={'size-4 shrink-0 transition-transform ' + (open ? 'rotate-180' : '')}
          aria-hidden
        />
      </button>
      {open && (
        <div id={id} className="border-t-2 border-hairline p-4 md:px-5">
          <CallDetail call={call} />
        </div>
      )}
    </li>
  )
}

function FilterSelect({
  label,
  all,
  value,
  options,
  onChange,
}: {
  label: string
  all: string
  value?: string
  options: { id: string; name: string }[]
  onChange: (value?: string) => void
}) {
  return (
    <Select
      value={value ?? 'all'}
      onValueChange={(next) => onChange(next === 'all' ? undefined : next)}
    >
      <SelectTrigger aria-label={label} className="max-w-64 min-w-0 max-sm:w-full max-sm:max-w-none">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" className="max-w-[min(24rem,calc(100vw-2rem))]">
        <SelectItem value="all">{all}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.id} value={option.id} className="[overflow-wrap:anywhere]">
            {option.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-h-[240px] place-content-center justify-items-center gap-4 border-2 border-dashed border-frame p-6 text-center">
      <h2 className="display text-4xl">{title}</h2>
      <div className="max-w-md text-muted-foreground">{children}</div>
    </div>
  )
}

function Activity() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const { data: sources } = useSuspenseQuery(callSourcesQuery)
  const { data: settings } = useSuspenseQuery(callSettingsQuery)
  const list = useInfiniteQuery(callsQuery(search))
  const calls = list.data?.pages.flatMap((page) => page.calls) ?? []
  const filtered = Boolean(search.app || search.server || search.problems)
  function change(next: typeof search) {
    void navigate({ search: { ...search, ...next }, replace: true, resetScroll: false })
  }
  async function refresh() {
    const { error } = await list.refetch()
    if (error) {
      toast.error(message(error))
    }
  }
  return (
    <>
      <PageHeader number="03" title={m.nav_activity()} description={m.activity_description()}>
        <Button
          variant="outline"
          className="sm:shrink-0"
          disabled={list.isRefetching}
          aria-busy={list.isRefetching}
          onClick={() => void refresh()}
        >
          {list.isRefetching ? <Spinner /> : <RefreshCw />}
          {m.explore_refresh()}
        </Button>
      </PageHeader>
      {!settings.record && (
        <p className="border-2 border-frame bg-surface p-4">
          {m.activity_off()} <LogSettingsLink />
        </p>
      )}
      {(calls.length > 0 || filtered) && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <FilterSelect
            label={m.activity_app()}
            all={m.activity_all_apps()}
            value={search.app}
            options={sources.apps.map((app) =>
              app.id === 'owner' ? { ...app, name: m.activity_you() } : app,
            )}
            onChange={(app) => change({ app })}
          />
          <FilterSelect
            label={m.activity_server()}
            all={m.activity_all_servers()}
            value={search.server}
            options={sources.servers}
            onChange={(server) => change({ server })}
          />
          <Label className="flex min-h-11 items-center gap-3">
            <Checkbox
              checked={search.problems === true}
              onCheckedChange={(value) => change({ problems: value === true || undefined })}
            />
            {m.activity_problems()}
          </Label>
        </div>
      )}
      {list.isPending ? (
        <LoadingRows />
      ) : list.error && !calls.length ? (
        <Empty title={m.activity_empty()}>{message(list.error)}</Empty>
      ) : calls.length ? (
        <>
          <ul className="panel divide-y-2 divide-hairline">
            {calls.map((call) => (
              <CallRow key={call.id} call={call} />
            ))}
          </ul>
          {list.hasNextPage && (
            <div className="flex justify-center">
              <Button
                variant="outline"
                disabled={list.isFetchingNextPage}
                aria-busy={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {list.isFetchingNextPage && <Spinner />}
                {m.explore_more()}
              </Button>
            </div>
          )}
        </>
      ) : filtered ? (
        <Empty title={m.activity_no_match()}>
          <Button variant="outline" onClick={() => void navigate({ search: {}, replace: true })}>
            {m.activity_clear_filters()}
          </Button>
        </Empty>
      ) : (
        <Empty title={m.activity_empty()}>{m.activity_empty_help()}</Empty>
      )}
    </>
  )
}
