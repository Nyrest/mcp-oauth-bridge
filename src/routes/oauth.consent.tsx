import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useState } from 'react'
import { toast } from 'sonner'
import { ErrorScreen, LoadingRows, PendingButton, showError, Standalone } from '@/components/common'
import { Readout } from '@/components/signal'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import * as m from '@/paraglide/messages.js'
import { appKeys, consentQuery, RequestError, unwrap, upstreamQuery } from '@/queries/bridge'
import { submitConsent } from '@/server/fns/consent'
import type { getConsentDetails } from '@/server/fns/consent'

export const Route = createFileRoute('/oauth/consent')({
  loader: async ({ context, location }) => {
    const search = location.searchStr
    if (context.status.signedIn) {
      await Promise.all([
        context.queryClient.ensureQueryData(consentQuery(search)),
        context.queryClient.ensureQueryData(upstreamQuery),
      ])
    }
    return { search }
  },
  component: Consent,
  errorComponent: ErrorScreen,
  pendingComponent: LoadingRows,
})

function Consent() {
  const { search } = Route.useLoaderData()
  const { data: result } = useSuspenseQuery(consentQuery(search))
  if (!result.ok) {
    if (result.code === 'invalid_input') {
      return (
        <Standalone title={m.consent_invalid()}>
          <Link
            to="/"
            className="block text-center text-sm font-medium underline underline-offset-4"
          >
            {m.nav_servers()}
          </Link>
        </Standalone>
      )
    }
    return <ErrorScreen error={new RequestError(result.code)} />
  }
  return <ConsentForm key={search} search={search} details={result.data} />
}

type Details = Extract<Awaited<ReturnType<typeof getConsentDetails>>, { ok: true }>['data']

function ConsentForm({ search, details }: { search: string; details: Details }) {
  const client = useQueryClient()
  const { appName, appIcon, target } = details
  const { data: servers } = useSuspenseQuery(upstreamQuery)
  const [selected, setSelected] = useState(() =>
    target.kind === 'unified' ? target.servers.map((server) => server.id) : [],
  )
  const decide = useMutation({
    mutationFn: async (accept: boolean) =>
      unwrap(
        await submitConsent({
          data: {
            search,
            accept,
            upstreamIds: accept && target.kind === 'unified' ? selected : undefined,
          },
        }),
      ),
    onSuccess: async ({ redirectTo }, accept) => {
      await client.invalidateQueries({ queryKey: appKeys.all })
      toast.success(accept ? m.consent_accepted() : m.consent_denied())
      window.location.replace(redirectTo)
    },
    onError: showError,
  })
  const none = target.kind === 'unified' && !selected.length

  const available = target.kind === 'unified' ? target.servers : [target.server]
  return (
    <Standalone
      title={m.consent_pick({ app: appName })}
      intro="consent"
      app={{ name: appName, url: appIcon }}
    >
      <div className="space-y-4">
        {!available.length ? (
          <div className="space-y-3">
            <p>{m.consent_empty()}</p>
            <Link to="/" className="inline-flex min-h-11 items-center font-semibold underline">
              {m.consent_add()}
            </Link>
          </div>
        ) : (
          <>
            {target.kind === 'unified' ? (
              <div className="flex flex-wrap items-center justify-between">
                <Button
                  variant="ghost"
                  className="px-0"
                  disabled={decide.isPending}
                  onClick={() => setSelected(available.map((server) => server.id))}
                >
                  {m.consent_all()}
                </Button>
                <Button
                  variant="ghost"
                  className="px-0"
                  disabled={decide.isPending}
                  onClick={() => setSelected([])}
                >
                  {m.consent_clear()}
                </Button>
              </div>
            ) : (
              <p>{m.consent_single({ server: target.server.name })}</p>
            )}
            <div className="grid gap-3">
              {available.map((server) => {
                const counts = servers.find((s) => s.id === server.id)?.counts ?? null
                const content = (
                  <span className="grid min-w-0 gap-1.5 text-start">
                    <span className="display text-[22px]">{server.name}</span>
                    <Readout counts={counts} compact />
                  </span>
                )
                return target.kind === 'single' ? (
                  <div className="consent-tile" data-state="checked" key={server.id}>
                    {content}
                  </div>
                ) : (
                  <label key={server.id} className="consent-tile cursor-pointer">
                    <Checkbox
                      disabled={decide.isPending}
                      checked={selected.includes(server.id)}
                      onCheckedChange={(checked) =>
                        setSelected((ids) =>
                          checked ? [...ids, server.id] : ids.filter((id) => id !== server.id),
                        )
                      }
                    />
                    {content}
                  </label>
                )
              })}
            </div>
            {none && (
              <p role="status" className="hint">
                {m.consent_select()}
              </p>
            )}
          </>
        )}
        <p className="hint">{m.consent_help()}</p>
        <div className="grid gap-3">
          <PendingButton
            disabled={none || decide.isPending}
            pending={decide.isPending && decide.variables}
            onClick={() => decide.mutate(true)}
          >
            {m.consent_allow()}
          </PendingButton>
          <PendingButton
            variant="outline"
            disabled={decide.isPending}
            pending={decide.isPending && !decide.variables}
            onClick={() => decide.mutate(false)}
          >
            {m.common_cancel()}
          </PendingButton>
        </div>
      </div>
    </Standalone>
  )
}
