import { useMutation, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { FileJson } from 'lucide-react'
import { useId, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { BackLink, ErrorScreen, LoadingRows, PendingButton, showError } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { freeSlug, readServers } from '@/lib/server-import'
import type { ImportEntry } from '@/lib/server-import'
import * as m from '@/paraglide/messages.js'
import { message, unwrap, upstreamQuery } from '@/queries/bridge'
import { useRefreshServers } from '@/queries/servers'
import { createUpstream, detectUpstream, testUpstream } from '@/server/fns/upstreams'

export const Route = createFileRoute('/import')({
  loader: async ({ context }) => {
    if (context.status.signedIn) {
      await context.queryClient.ensureQueryData(upstreamQuery)
    }
  },
  component: ImportServers,
  errorComponent: ErrorScreen,
  pendingComponent: LoadingRows,
})

const example = `{
  "mcpServers": {
    "github": { "url": "https://example.com/mcp" }
  }
}`

function sameAddress(a: string, b: string) {
  return (URL.parse(a)?.href ?? a) === (URL.parse(b)?.href ?? b)
}

async function addServer({ name, url, token, headers }: ImportEntry, slug: string) {
  const hasLogin = token || headers.some((row) => row.name.toLowerCase() === 'authorization')
  const support = hasLogin
    ? undefined
    : await detectUpstream({ data: { url } }).catch(() => undefined)
  const oauth = support?.ok === true && support.data.kind === 'oauth'
  const saved = unwrap(
    await createUpstream({
      data: { name, slug, url, token, headers, authType: oauth ? 'oauth' : 'token' },
    }),
  )
  if (!oauth) {
    // Fills in the status on the dashboard. The server is saved either way.
    await testUpstream({ data: { id: saved.id } }).catch(() => undefined)
  }
}

function notes(entry: ImportEntry, added: boolean) {
  if (entry.problem) {
    return [entry.problem === 'local' ? m.import_local() : m.import_address()]
  }
  if (added) {
    return [m.import_added()]
  }
  return [
    entry.token && m.import_token(),
    entry.headers.length > 0 && m.import_headers(),
    entry.incomplete && m.import_incomplete(),
    entry.off && m.import_off(),
  ].flatMap((note) => note || [])
}

function ImportServers() {
  const navigate = Route.useNavigate()
  const { data: servers } = useSuspenseQuery(upstreamQuery)
  const refresh = useRefreshServers()
  const id = useId()
  const file = useRef<HTMLInputElement>(null)
  // A second click can arrive before the button turns off.
  const busy = useRef(false)
  const [source, setSource] = useState('')
  // Only what the owner changed. Everything that can be added starts out chosen.
  const [choices, setChoices] = useState<Record<number, boolean>>({})
  const [errors, setErrors] = useState<Record<number, string>>({})
  const entries = useMemo(() => readServers(source), [source])
  const rows = (entries ?? []).map((entry, index) => {
    const added = servers.some((server) => sameAddress(server.url, entry.url))
    const possible = !entry.problem
    return {
      entry,
      index,
      added,
      possible,
      chosen: possible && (choices[index] ?? (!added && !entry.off)),
    }
  })
  const chosen = rows.filter((row) => row.chosen)

  function read(value: string) {
    setSource(value)
    setChoices({})
    setErrors({})
  }

  // The entries hold secrets, so they stay out of the mutation's variables.
  const add = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      const used = new Set(servers.map((server) => server.slug))
      const jobs = chosen.map(({ entry, index }) => ({
        index,
        run: addServer(entry, freeSlug(entry.name, used)),
      }))
      const results = await Promise.allSettled(jobs.map((job) => job.run))
      const failed = results.flatMap((result, at) =>
        result.status === 'rejected' ? [[jobs[at].index, message(result.reason)] as const] : [],
      )
      return { count: jobs.length - failed.length, failed }
    },
    onSuccess: async ({ count, failed }) => {
      setErrors(Object.fromEntries(failed))
      // Added servers now show as already added. Failed ones stay chosen for another try.
      const retry = new Set(failed.map(([at]) => at))
      setChoices(Object.fromEntries(rows.map(({ index }) => [index, retry.has(index)])))
      await refresh()
      if (count) {
        toast.success(m.import_done({ count }))
      }
      if (!failed.length) {
        await navigate({ to: '/', replace: true })
      }
    },
    onSettled: () => {
      busy.current = false
    },
  })

  return (
    <div className="mx-auto max-w-2xl">
      <BackLink />
      <h1 className="display page-title compact mt-2 mb-3 pb-1" tabIndex={-1}>
        {m.import_title()}
      </h1>
      <p className="mb-8 text-muted-foreground">{m.import_description()}</p>
      <form
        method="post"
        className="panel"
        onSubmit={(event) => {
          event.preventDefault()
          if (chosen.length && !busy.current) {
            busy.current = true
            add.mutate()
          }
        }}
      >
        <fieldset className="grid min-w-0 gap-5 p-5 md:p-7" inert={add.isPending}>
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-x-4">
              <Label htmlFor={id}>{m.import_label()}</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="px-0"
                onClick={() => file.current?.click()}
              >
                <FileJson />
                {m.import_file()}
              </Button>
              <input
                ref={file}
                type="file"
                hidden
                accept=".json,.jsonc,application/json"
                onChange={(event) => {
                  const picked = event.currentTarget.files?.[0]
                  // Lets the same file be picked again after it changed.
                  event.currentTarget.value = ''
                  picked?.text().then(read, showError)
                }}
              />
            </div>
            <Textarea
              id={id}
              autoFocus
              rows={8}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              className="font-mono text-[13px]"
              placeholder={example}
              value={source}
              aria-invalid={Boolean(source.trim()) && !entries}
              aria-describedby={id + '-hint'}
              onChange={(event) => read(event.target.value)}
            />
            <p id={id + '-hint'} className="hint" aria-live="polite">
              {source.trim() && !entries ? (
                <span className="text-destructive">{m.import_invalid()}</span>
              ) : (
                m.import_help()
              )}
            </p>
          </div>
          {rows.length > 0 && (
            <div className="grid gap-3">
              <h2 className="mono-label">{m.import_found()}</h2>
              <ul className="divide-y-2 divide-hairline border-2 border-frame">
                {rows.map(({ entry, index, added, possible, chosen: checked }) => (
                  <li key={index}>
                    <label
                      className={
                        'flex items-start gap-4 p-4 ' + (possible ? 'cursor-pointer' : 'bg-paper')
                      }
                    >
                      <Checkbox
                        className="mt-0.5"
                        checked={checked}
                        disabled={!possible}
                        onCheckedChange={(value) =>
                          setChoices({ ...choices, [index]: value === true })
                        }
                      />
                      <span className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
                        <span className="font-semibold">{entry.name}</span>
                        {entry.url && (
                          <span className="font-mono text-[13px] text-muted-foreground">
                            {entry.url}
                          </span>
                        )}
                        {notes(entry, added).map((note) => (
                          <span key={note} className="hint">
                            {note}
                          </span>
                        ))}
                        {errors[index] && (
                          <span role="alert" className="text-sm text-destructive">
                            {errors[index]}
                          </span>
                        )}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </fieldset>
        <div className="flex flex-wrap items-center justify-end gap-4 border-t-2 border-frame p-5 md:px-7">
          {add.isPending && <p className="hint me-auto">{m.import_pending()}</p>}
          <PendingButton
            className="max-sm:w-full"
            pending={add.isPending}
            disabled={!chosen.length}
          >
            {chosen.length ? m.import_add({ count: chosen.length }) : m.servers_add()}
          </PendingButton>
        </div>
      </form>
    </div>
  )
}
