import { useMutation } from '@tanstack/react-query'
import { ChevronDown, CircleAlert, CircleCheck, Eye, EyeOff, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Readout } from './signal'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'

import * as m from '@/paraglide/messages.js'
import { message, RequestError, testMessage, unwrap } from '@/queries/bridge'
import { useRefreshServers, useTestServer } from '@/queries/servers'
import { createUpstream, updateUpstream } from '@/server/fns/upstreams'
import type { UpstreamView } from '@/server/types'
import { Field, PendingButton, showError } from './common'

function shortName(value: string) {
  return value
    .normalize('NFKD')
    .replaceAll(/\p{Mark}/gu, '')
    .toLowerCase()
    .replace(/^[^a-z]+/, '')
    .replaceAll(/[^a-z0-9]+/g, '-')
    .slice(0, 32)
    .replace(/-$/, '')
}

type Header = { id: string; name: string; saved?: string }

export function ServerForm({
  server,
  focusToken,
  opener,
  origin,
  close,
}: {
  server?: UpstreamView
  focusToken?: boolean
  opener: HTMLButtonElement | null
  origin: string
  close: () => void
}) {
  const tokenInput = useRef<HTMLInputElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const [name, setName] = useState(server?.name ?? '')
  const [url, setUrl] = useState(server?.url ?? '')
  const [token, setToken] = useState('')
  const [headerValues, setHeaderValues] = useState<Record<string, string>>({})
  const [customSlug, setCustomSlug] = useState(server?.slug)
  const slug = customSlug ?? shortName(name)
  const [options, setOptions] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [removeToken, setRemoveToken] = useState(false)
  const [headers, setHeaders] = useState<Header[]>(
    () => server?.headerNames.map((key) => ({ id: 'saved-' + key, name: key, saved: key })) ?? [],
  )
  const [headersEdited, setHeadersEdited] = useState(false)
  const refresh = useRefreshServers()
  function suggestName(value: string) {
    if (name.trim()) {
      return
    }
    const host = URL.parse(value.trim())?.hostname
    if (!host) {
      return
    }
    const label = host.split('.').at(-2) ?? host
    setName(label.charAt(0).toUpperCase() + label.slice(1))
  }

  // Read credentials only at submission. Mutation variables stay empty.
  function connection() {
    const data = new FormData(form.current ?? undefined)
    return {
      url: String(data.get('url')).trim(),
      token: removeToken ? '' : String(data.get('token') ?? '') || undefined,
      headers: headersEdited
        ? headers.map((row) => {
            const value = String(data.get('value-' + row.id) ?? '')
            return { name: row.name.trim(), value: row.name === row.saved && !value ? null : value }
          })
        : undefined,
    }
  }
  const test = useTestServer(() => ({ ...connection(), id: server?.id }), 'inline')
  const resultPanel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (test.data) {
      resultPanel.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [test.data])
  const save = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      const data = { ...connection(), name: name.trim(), slug }
      return unwrap(
        server
          ? await updateUpstream({ data: { ...data, id: server.id } })
          : await createUpstream({ data }),
      )
    },
    onError: (error) => {
      if (
        error instanceof RequestError &&
        (error.code.startsWith('slug_') || error.code === 'invalid_input')
      ) {
        setOptions(true)
      }
      showError(error)
    },
    onSuccess: async (saved) => {
      await refresh()
      toast.success(server ? m.common_saved() : m.servers_added())
      close()
      if (!server) {
        test.mutate(saved.id)
      }
    },
  })
  const pending = test.isPending || save.isPending
  const error = save.error ?? test.error
  const code = error instanceof RequestError ? error.code : undefined
  const slugError = code?.startsWith('slug_') ? message(error) : undefined
  const addressError = code === 'invalid_url' ? message(error) : undefined
  function reset() {
    if (!test.isIdle) {
      test.reset()
    }
    if (!save.isIdle) {
      save.reset()
    }
  }
  function changeHeaders(next: Header[]) {
    reset()
    setHeadersEdited(true)
    setHeaders(next)
  }
  const title = server?.name ?? m.servers_add()
  const content = (
    <form
      method="post"
      ref={form}
      className="flex min-h-0 flex-1 flex-col"
      onChange={reset}
      onSubmit={(event) => {
        event.preventDefault()
        if (!pending) {
          test.reset()
          save.mutate()
        }
      }}
    >
      <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
        <fieldset className="grid min-w-0 gap-5 pt-1" inert={pending}>
          <Field
            label={m.common_name()}
            placeholder={m.server_form_name_example()}
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Field
            label={m.server_form_address()}
            placeholder={m.server_form_address_example()}
            name="url"
            autoComplete="off"
            inputMode="url"
            required
            value={url}
            className="font-mono"
            onBlur={(event) => suggestName(event.currentTarget.value)}
            onPaste={(event) => suggestName(event.clipboardData.getData('text/plain'))}
            onChange={(event) => setUrl(event.target.value)}
            error={addressError}
          />
          <div className="grid gap-2">
            <Label htmlFor="token">{m.server_form_token()}</Label>
            <div className="relative">
              <Input
                id="token"
                ref={tokenInput}
                name="token"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                type={showToken ? 'text' : 'password'}
                className="pe-10"
                disabled={removeToken}
                autoComplete="new-password"
                placeholder={
                  server?.hasToken && !removeToken && !server.tokenUnreadable
                    ? m.server_form_saved()
                    : undefined
                }
              />
              <Button
                size="icon-sm"
                type="button"
                variant="ghost"
                disabled={removeToken}
                className="absolute end-0 top-0"
                aria-label={showToken ? m.server_form_hide() : m.server_form_show()}
                onClick={() => setShowToken(!showToken)}
              >
                {showToken ? <EyeOff /> : <Eye />}
              </Button>
            </div>
            <p className="hint">
              {removeToken ? m.server_form_removing() : m.server_form_token_help()}
            </p>
            {server?.tokenUnreadable && !removeToken && (
              <p className="text-sm text-destructive">{m.servers_token_needed()}</p>
            )}
            {server?.hasToken && (
              <Button
                variant="ghost"
                type="button"
                className={`justify-self-start p-0 ${removeToken ? '' : 'text-destructive'}`}
                onClick={() => {
                  reset()
                  setRemoveToken(!removeToken)
                }}
              >
                {removeToken ? m.server_form_undo() : m.server_form_remove()}
              </Button>
            )}
          </div>
          <Collapsible open={options} onOpenChange={setOptions}>
            <CollapsibleTrigger
              type="button"
              className="under group flex min-h-11 items-center gap-1 text-sm font-semibold"
            >
              {m.server_form_more()}
              <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
            </CollapsibleTrigger>
            <CollapsibleContent forceMount className="grid gap-5 pt-5 data-[state=closed]:hidden">
              <Field
                label={m.server_form_slug()}
                value={slug}
                onChange={(event) => setCustomSlug(event.target.value)}
                autoCapitalize="off"
                error={slugError}
                help={
                  <>
                    <span className="font-mono">
                      {origin}/mcp/<mark className="bg-signal text-on-signal">{slug}</mark>
                    </span>
                    {server && slug !== server.slug && (
                      <p className="mt-1 text-destructive">{m.server_form_slug_warning()}</p>
                    )}
                  </>
                }
              />
              <div className="grid gap-2">
                <h3 className="mono-label">{m.server_form_headers()}</h3>
                {headers.map((row) => (
                  <div key={row.id} className="flex items-center gap-2">
                    <Input
                      aria-label={m.server_form_header_name()}
                      placeholder={m.server_form_header_name()}
                      value={row.name}
                      autoComplete="off"
                      onChange={(event) =>
                        changeHeaders(
                          headers.map((other) =>
                            other.id === row.id ? { ...row, name: event.target.value } : other,
                          ),
                        )
                      }
                    />
                    <Input
                      type="password"
                      autoComplete="new-password"
                      name={'value-' + row.id}
                      aria-label={m.server_form_header_value()}
                      value={headerValues[row.id] ?? ''}
                      onChange={(event) => {
                        setHeadersEdited(true)
                        setHeaderValues({ ...headerValues, [row.id]: event.target.value })
                      }}
                      placeholder={
                        row.name === row.saved ? m.common_saved() : m.server_form_header_value()
                      }
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="shrink-0"
                      aria-label={m.server_form_header_remove()}
                      onClick={() => changeHeaders(headers.filter((other) => other.id !== row.id))}
                    >
                      <X />
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="justify-self-start"
                  onClick={() => changeHeaders([...headers, { id: crypto.randomUUID(), name: '' }])}
                >
                  <Plus />
                  {m.server_form_header_add()}
                </Button>
              </div>
            </CollapsibleContent>
          </Collapsible>
          {error && !slugError && !addressError && (
            <p role="alert" className="text-sm text-destructive">
              {message(error)}
            </p>
          )}
        </fieldset>
        {test.data && (
          <Alert
            ref={resultPanel}
            className={'test-panel mt-4 scroll-mb-5 ' + (test.data.ok ? 'bg-signal' : 'bg-fault')}
          >
            {test.data.ok ? <CircleCheck /> : <CircleAlert />}
            <AlertDescription>
              {test.data.ok ? (
                <>
                  <strong className="mono-label">{m.server_form_success()}</strong>
                  <Readout counts={test.data.counts} compact />
                </>
              ) : (
                testMessage(test.data)
              )}
            </AlertDescription>
          </Alert>
        )}
      </div>
      <div className="flex flex-col-reverse gap-3 border-t p-5 sm:flex-row sm:justify-between sm:px-6">
        <PendingButton
          disabled={pending}
          type="button"
          variant="outline"
          pending={test.isPending}
          onClick={() => {
            save.reset()
            test.mutate()
          }}
        >
          {m.servers_test()}
        </PendingButton>
        <PendingButton disabled={pending} pending={save.isPending}>
          {m.common_save()}
        </PendingButton>
      </div>
    </form>
  )

  function onOpenChange(open: boolean) {
    if (!pending && !open) {
      close()
    }
  }
  return (
    <Sheet open onOpenChange={onOpenChange}>
      <SheetContent
        className="server-form"
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const target =
            opener?.isConnected && !opener.disabled
              ? opener
              : document.querySelector<HTMLElement>('main h1')
          target?.focus()
        }}
        onOpenAutoFocus={(event) => {
          if (focusToken) {
            event.preventDefault()
            tokenInput.current?.focus()
          }
        }}
      >
        <div className="border-b p-5 pe-14 sm:ps-6">
          <p className="mono-label mb-2 text-muted-foreground">
            {server ? m.server_form_edit() : m.server_form_new()}
          </p>
          <SheetTitle className="display truncate py-1 text-4xl" title={title}>
            {title}
          </SheetTitle>
        </div>
        {content}
      </SheetContent>
    </Sheet>
  )
}
