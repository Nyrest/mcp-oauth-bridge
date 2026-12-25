import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { setAppItemsDisabled, setItemsDisabled } from '@/lib/disabled-items'
import type { AppDisabledItems, ItemKind } from '@/lib/disabled-items'
import * as m from '@/paraglide/messages.js'
import { setAppItemsEnabled } from '@/server/fns/apps'
import {
  detectUpstream,
  setUpstreamEnabled,
  setUpstreamItemsEnabled,
  startUpstreamSignIn,
  testUpstream,
} from '@/server/fns/upstreams'
import type { UpstreamInput, UpstreamView } from '@/server/types'
import {
  appKeys,
  appsQuery,
  consentKeys,
  message,
  RequestError,
  testMessage,
  unwrap,
  upstreamKeys,
  upstreamQuery,
} from './bridge'

export function useRefreshServers() {
  const client = useQueryClient()
  return () =>
    Promise.all(
      [upstreamKeys.all, appKeys.all, consentKeys.all].map((queryKey) =>
        client.invalidateQueries({ queryKey }),
      ),
    )
}

export function useToggle(server: UpstreamView) {
  const client = useQueryClient()
  const refresh = useRefreshServers()
  const mutationKey = ['toggle']
  function update(enabled: boolean) {
    client.setQueryData(upstreamQuery.queryKey, (rows) =>
      rows?.map((row) => (row.id === server.id ? { ...row, enabled } : row)),
    )
  }
  return useMutation({
    mutationKey,
    mutationFn: async (enabled: boolean) => {
      unwrap(await setUpstreamEnabled({ data: { id: server.id, enabled } }))
    },
    onMutate: async (enabled) => {
      await client.cancelQueries({ queryKey: upstreamKeys.all })
      update(enabled)
      return server.enabled
    },
    onError: (error, _, previous) => {
      if (previous !== undefined) {
        update(previous)
      }
      toast.error(message(error))
    },
    onSuccess: (_, enabled) => {
      toast.success(enabled ? m.servers_enabled() : m.servers_disabled())
    },
    onSettled: async () => {
      if (client.isMutating({ mutationKey }) === 1) {
        await refresh()
      }
    },
  })
}

type ItemsToggleInput = { kind: ItemKind; items: string[]; enabled: boolean }

export function useToggleItems(serverId: string) {
  const client = useQueryClient()
  const refresh = useRefreshServers()
  const mutationKey = ['toggle-items', serverId]
  return useMutation({
    mutationKey,
    mutationFn: async ({ kind, items, enabled }: ItemsToggleInput) =>
      unwrap(await setUpstreamItemsEnabled({ data: { id: serverId, kind, items, enabled } })),
    onMutate: async ({ kind, items, enabled }) => {
      await client.cancelQueries({ queryKey: upstreamKeys.all })
      const previous = client.getQueryData(upstreamQuery.queryKey)
      client.setQueryData(upstreamQuery.queryKey, (rows) =>
        rows?.map((row) =>
          row.id === serverId
            ? { ...row, disabledItems: setItemsDisabled(row.disabledItems, kind, items, !enabled) }
            : row,
        ),
      )
      return previous
    },
    onError: (error, _, previous) => {
      if (previous) {
        client.setQueryData(upstreamQuery.queryKey, previous)
      }
      toast.error(message(error))
    },
    onSuccess: (updated, { enabled }) => {
      if (client.isMutating({ mutationKey }) === 1) {
        client.setQueryData(upstreamQuery.queryKey, (rows) =>
          rows?.map((row) => (row.id === serverId ? updated : row)),
        )
      }
      toast.success(enabled ? m.items_saved_on() : m.items_saved_off())
    },
    onSettled: async () => {
      if (client.isMutating({ mutationKey }) === 1) {
        await refresh()
      }
    },
  })
}

type AppItemsToggleInput = {
  upstreamId: string
  kind: ItemKind
  items: string[]
  enabled: boolean
}

export function useToggleAppItems(clientId: string) {
  const client = useQueryClient()
  const mutationKey = ['toggle-app-items', clientId]
  return useMutation({
    mutationKey,
    mutationFn: async ({ upstreamId, kind, items, enabled }: AppItemsToggleInput) =>
      unwrap(await setAppItemsEnabled({ data: { clientId, upstreamId, kind, items, enabled } })),
    onMutate: async ({ upstreamId, kind, items, enabled }) => {
      await client.cancelQueries({ queryKey: appKeys.all })
      const previous = client.getQueryData(appsQuery.queryKey)
      client.setQueryData(appsQuery.queryKey, (apps) =>
        apps?.map((app) =>
          app.clientId === clientId
            ? {
                ...app,
                disabledItems: setAppItemsDisabled(
                  app.disabledItems,
                  upstreamId,
                  kind,
                  items,
                  !enabled,
                ),
              }
            : app,
        ),
      )
      return previous
    },
    onError: (error, _, previous) => {
      if (previous) {
        client.setQueryData(appsQuery.queryKey, previous)
      }
      toast.error(message(error))
    },
    onSuccess: (updated: AppDisabledItems, { enabled }) => {
      if (client.isMutating({ mutationKey }) === 1) {
        client.setQueryData(appsQuery.queryKey, (apps) =>
          apps?.map((app) =>
            app.clientId === clientId ? { ...app, disabledItems: updated } : app,
          ),
        )
      }
      toast.success(enabled ? m.items_saved_on() : m.items_saved_off())
    },
    onSettled: async () => {
      if (client.isMutating({ mutationKey }) === 1) {
        await client.invalidateQueries({ queryKey: appKeys.all })
      }
    },
  })
}

/** Asks a server how it lets clients in. The mutation variable is the address that was checked. */
export function useDetectAccess() {
  return useMutation({
    gcTime: 0,
    mutationFn: async (url: string) => unwrap(await detectUpstream({ data: { url } })),
  })
}

/** Leaves the app for the server's own sign-in page. It returns to `/?signin=...`. */
export function useServerSignIn(server: UpstreamView, needsAppDetails: () => void) {
  const refresh = useRefreshServers()
  return useMutation({
    gcTime: 0,
    mutationFn: async () => unwrap(await startUpstreamSignIn({ data: { id: server.id } })),
    onSuccess: ({ url }) => {
      toast.message(m.servers_sign_in_opening())
      window.location.assign(url)
    },
    onError: async (error) => {
      toast.error(message(error))
      if (error instanceof RequestError && error.code === 'app_details_needed') {
        needsAppDetails()
      }
      await refresh()
    },
  })
}

type TestInput = { id: string } | (Omit<UpstreamInput, 'name' | 'slug'> & { id?: string })
export function useTestServer(input: () => TestInput, feedback: 'toast' | 'inline' = 'toast') {
  const client = useQueryClient()
  return useMutation({
    gcTime: 0,
    mutationFn: async (savedId: string | void) => {
      const data = savedId ? { id: savedId } : input()
      const result = unwrap(await testUpstream({ data }))
      if (data.id) {
        await client.invalidateQueries({ queryKey: upstreamKeys.all })
      }
      return result
    },
    onSuccess: (result, savedId) => {
      if (feedback === 'inline' && !savedId) {
        return
      }
      if (result.ok) {
        toast.success(testMessage(result))
      } else {
        toast.error(testMessage(result))
      }
    },
    onError: (error, savedId) => {
      if (feedback === 'toast' || savedId) {
        toast.error(message(error))
      }
    },
  })
}
