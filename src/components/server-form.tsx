import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  Plus,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Readout } from './signal'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

import { shortName } from '@/lib/short-name'
import * as m from '@/paraglide/messages.js'
import { message, RequestError, testMessage, unwrap } from '@/queries/bridge'
import { itemKeys } from '@/queries/explore'
import { useDetectAccess, useRefreshServers, useTestServer } from '@/queries/servers'
import { createUpstream, startUpstreamSignIn, updateUpstream } from '@/server/fns/upstreams'
import type { AuthType, SignInSupport, UpstreamView } from '@/server/types'
import { AppDetails } from './app-details'
import { Field, PendingButton, showError, Spinner } from './common'

/** Which part of the form to open at: the token, or the owner's own app details. */
export type FormFocus = 'token' | 'app'

const accessChoices = [
  ['oauth', m.server_form_access_sign_in, LogIn],
  ['token', m.server_form_access_token, KeyRound],
] as const

function accessHint(
  authType: AuthType,
  support: SignInSupport | undefined,
  signIn: 'connected' | 'expired' | undefined,
) {
  if (authType === 'oauth') {
    if (signIn === 'connected') {
      return m.server_form_signed_in()
    }
    if (signIn === 'expired') {
      return m.server_form_sign_in_ended()
    }
    return support?.kind === 'oauth'
      ? m.server_form_sign_in_at({ host: support.host })
      : m.server_form_sign_in_help()
  }
  switch (support?.kind) {
    case 'oauth':
      return m.server_form_found_sign_in()
    case 'token':
      return m.server_form_found_token()
    case 'open':
      return m.server_form_found_open()
    default:
      return null
  }
}

type Header = { id: string; name: string; saved?: string }

export function ServerForm({
  server,
  focus,
  origin,
  onSaved,
}: {
  server?: UpstreamView
  focus?: FormFocus
  origin: string
  // Called before leaving to sign in too, so coming back lands on the saved server.
  onSaved: (saved: UpstreamView) => Promise<void>
}) {
  const client = useQueryClient()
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

  const detect = useDetectAccess()
  const address = url.trim()
  const checked = detect.variables === address
  const checking = checked && detect.isPending
  const support = checked ? detect.data : undefined
  // Undefined until the owner picks one, so the detected answer can fill it in.
  const [chosen, setChosen] = useState<AuthType | undefined>(server?.authType)
  const authType = chosen ?? (support?.kind === 'oauth' ? 'oauth' : 'token')
  const savedClientId = server?.signIn?.clientId ?? ''
  const [clientId, setClientId] = useState(savedClientId)
  const savedScope = server?.signIn?.scope ?? ''
  const [scope, setScope] = useState(savedScope)
  const [ownApp, setOwnApp] = useState(savedClientId !== '')
  const [appRequired, setAppRequired] = useState(focus === 'app')
  const appNeeded = appRequired || (support?.kind === 'oauth' && support.setup === 'manual')
  const showApp = appNeeded || ownApp
  const signInState =
    server?.signIn && server.signIn.state !== 'signed_out' && address === server.url
      ? server.signIn.state
      : undefined
  const keepsSignIn =
    signInState === 'connected' &&
    (showApp ? clientId.trim() : '') === savedClientId &&
    (!showApp || scope.trim() === savedScope)
  // Saved secrets are only for the saved address. A different one needs them again.
  const moved = server !== undefined && URL.parse(address)?.href !== URL.parse(server.url)?.href
  const tokenNeeded = moved && server.hasToken && authType === 'token' && !removeToken
  const headersNeeded = moved && headers.some((row) => row.saved && row.name === row.saved)
  // A new server is saved before the owner leaves to sign in. Later tries update that one.
  const [savedId, setSavedId] = useState(server?.id)

  const { mutate: detectAccess } = detect
  function check(value: string) {
    const next = value.trim()
    if (/^https?:\/\/[^/]/i.test(next) && URL.canParse(next) && next !== detect.variables) {
      detectAccess(next)
    }
  }
  // Find out whether a server that still needs signing in also needs the owner's app details.
  const recheck =
    server?.signIn && server.signIn.state !== 'connected' && !savedClientId ? server.url : undefined
  useEffect(() => {
    if (recheck) {
      detectAccess(recheck)
    }
  }, [recheck, detectAccess])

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
  function connection(access = authType) {
    const data = new FormData(form.current ?? undefined)
    const savedToken = removeToken ? '' : String(data.get('token') ?? '') || undefined
    const appDetails = showApp
      ? {
          id: clientId.trim(),
          secret: String(data.get('client-secret') ?? '') || undefined,
          scope,
        }
      : null
    return {
      url: String(data.get('url')).trim(),
      authType: access,
      client: access === 'oauth' ? appDetails : undefined,
      token: access === 'oauth' ? undefined : savedToken,
      headers:
        headersEdited || headersNeeded
          ? headers.map((row) => {
              const value = String(data.get('value-' + row.id) ?? '')
              return {
                name: row.name.trim(),
                value: row.name === row.saved && !value ? null : value,
              }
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
      let access = authType
      if (!chosen && !support) {
        // Saved before the check finished, or without leaving the address field.
        const found = await detect.mutateAsync(address).catch(() => undefined)
        if (found?.kind === 'oauth') {
          access = 'oauth'
          if (found.setup === 'manual' && !showApp) {
            throw new RequestError('app_details_needed')
          }
        }
      }
      const data = { ...connection(access), name: name.trim(), slug }
      const saved = unwrap(
        savedId
          ? await updateUpstream({ data: { ...data, id: savedId } })
          : await createUpstream({ data }),
      )
      setSavedId(saved.id)
      if (!saved.signIn || saved.signIn.state === 'connected') {
        return { saved }
      }
      setChosen('oauth')
      await refresh()
      return { saved, signIn: unwrap(await startUpstreamSignIn({ data: { id: saved.id } })) }
    },
    onError: (error) => {
      if (
        error instanceof RequestError &&
        (error.code.startsWith('slug_') || error.code === 'invalid_input')
      ) {
        setOptions(true)
      }
      if (error instanceof RequestError && error.code === 'app_details_needed') {
        setAppRequired(true)
      }
      showError(error)
    },
    onSuccess: async ({ saved, signIn }) => {
      if (signIn) {
        toast.message(m.servers_sign_in_opening())
        await onSaved(saved)
        window.location.assign(signIn.url)
        return
      }
      await refresh()
      toast.success(server ? m.common_saved() : m.servers_added())
      await onSaved(saved)
      // The new details may lead to a different server or account.
      await client.resetQueries({ queryKey: itemKeys.detail(saved.id) })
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
  return (
    <form
      method="post"
      ref={form}
      className="panel"
      onChange={reset}
      onSubmit={(event) => {
        event.preventDefault()
        if (!pending) {
          test.reset()
          save.mutate()
        }
      }}
    >
      <div className="p-5 md:p-7">
        <fieldset className="grid min-w-0 gap-5" inert={pending}>
          <Field
            label={m.server_form_address()}
            placeholder={m.server_form_address_example()}
            name="url"
            autoComplete="off"
            inputMode="url"
            required
            autoFocus={!server}
            value={url}
            className="font-mono"
            onBlur={(event) => {
              suggestName(event.currentTarget.value)
              check(event.currentTarget.value)
            }}
            onPaste={(event) => {
              const field = event.currentTarget
              suggestName(event.clipboardData.getData('text/plain'))
              // The pasted text reaches the field after this event.
              setTimeout(() => check(field.value))
            }}
            onChange={(event) => {
              setUrl(event.target.value)
              // Another server may not need the owner's app details.
              setAppRequired(false)
            }}
            error={addressError}
          />
          <Field
            label={m.common_name()}
            placeholder={m.server_form_name_example()}
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <div className="grid gap-2">
            <h3 id="access" className="mono-label">
              {m.server_form_access()}
            </h3>
            <ToggleGroup
              type="single"
              variant="outline"
              spacing={2}
              aria-labelledby="access"
              className="grid w-full grid-cols-2"
              value={authType}
              onValueChange={(value) => {
                if (value === 'oauth' || value === 'token') {
                  reset()
                  setChosen(value)
                }
              }}
            >
              {accessChoices.map(([value, label, Icon]) => (
                <ToggleGroupItem key={value} value={value} className="access-choice">
                  <Icon aria-hidden />
                  {label()}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <p
              className={
                'hint flex items-center gap-2 empty:hidden ' +
                (authType === 'oauth' && signInState === 'expired' ? 'text-destructive' : '')
              }
              aria-live="polite"
            >
              {checking ? (
                <>
                  <Spinner />
                  {m.server_form_checking()}
                </>
              ) : (
                accessHint(authType, support, signInState)
              )}
            </p>
          </div>
          {authType === 'oauth' ? (
            <>
              {!appNeeded && (
                <Label className="flex min-h-11 items-center gap-3">
                  <Checkbox
                    checked={ownApp}
                    onCheckedChange={(value) => {
                      reset()
                      setOwnApp(value === true)
                    }}
                  />
                  {m.server_form_app_optional()}
                </Label>
              )}
              {showApp && (
                <AppDetails
                  origin={origin}
                  required={appNeeded}
                  clientId={clientId}
                  onClientId={setClientId}
                  scope={scope}
                  onScope={setScope}
                  secretSaved={
                    server?.signIn?.hasClientSecret === true && clientId.trim() === savedClientId
                  }
                  autoFocus={appRequired}
                />
              )}
            </>
          ) : (
            <div className="grid gap-2">
              <Label htmlFor="token">{m.server_form_token()}</Label>
              <div className="relative">
                <Input
                  id="token"
                  autoFocus={focus === 'token'}
                  name="token"
                  value={token}
                  onChange={(event) => {
                    setToken(event.target.value)
                    // A typed token is a choice: a late answer from the check must not hide it.
                    setChosen('token')
                  }}
                  type={showToken ? 'text' : 'password'}
                  className="pe-10"
                  disabled={removeToken}
                  autoComplete="new-password"
                  required={tokenNeeded}
                  placeholder={
                    server?.hasToken && !moved && !removeToken && !server.tokenUnreadable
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
                {removeToken
                  ? m.server_form_removing()
                  : tokenNeeded
                    ? m.server_form_token_again()
                    : support?.kind === 'token'
                      ? m.server_form_token_help()
                      : m.server_form_token_optional()}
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
          )}
          <Collapsible open={options || headersNeeded} onOpenChange={setOptions}>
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
                {headersNeeded && <p className="hint">{m.server_form_headers_again()}</p>}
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
                      required={headersNeeded && row.name === row.saved}
                      value={headerValues[row.id] ?? ''}
                      onChange={(event) => {
                        setHeadersEdited(true)
                        setHeaderValues({ ...headerValues, [row.id]: event.target.value })
                      }}
                      placeholder={
                        row.name === row.saved && !moved ? m.common_saved() : m.server_form_header_value()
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
      <div className="flex flex-col-reverse gap-3 border-t-2 border-frame p-5 sm:flex-row sm:justify-between md:px-7">
        {(authType === 'token' || keepsSignIn) && (
          <PendingButton
            disabled={pending}
            type="button"
            variant="outline"
            pending={test.isPending}
            onClick={() => {
              save.reset()
              // Point at what is missing instead of trying without it.
              if ((tokenNeeded || headersNeeded) && !form.current?.reportValidity()) {
                return
              }
              test.mutate()
            }}
          >
            {m.servers_test()}
          </PendingButton>
        )}
        <PendingButton className="sm:ms-auto" disabled={pending} pending={save.isPending}>
          {authType === 'oauth' && !keepsSignIn ? m.server_form_save_sign_in() : m.common_save()}
        </PendingButton>
      </div>
    </form>
  )
}
