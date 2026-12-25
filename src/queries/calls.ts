import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import {
  getCallDetails,
  getCallSettings,
  getCallUsage,
  listCalls,
  listCallSources,
} from '@/server/fns/calls'
import type { CallFilter } from '@/server/types'
import { unwrap } from './bridge'

export const callKeys = {
  all: ['calls'] as const,
  list: (filter: CallFilter) => [...callKeys.all, 'list', filter] as const,
  sources: ['calls', 'sources'] as const,
  usage: ['calls', 'usage'] as const,
  detail: (id: string) => [...callKeys.all, 'detail', id] as const,
  // Not under `all`: changing a setting shouldn't reload the list, and the other way round.
  settings: ['call-settings'] as const,
}

export function callsQuery(filter: CallFilter) {
  return infiniteQueryOptions({
    queryKey: callKeys.list(filter),
    queryFn: async ({ pageParam }) =>
      unwrap(await listCalls({ data: { ...filter, cursor: pageParam } })),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next ?? undefined,
  })
}

export const callSourcesQuery = queryOptions({
  queryKey: callKeys.sources,
  queryFn: async () => unwrap(await listCallSources()),
})

/** What was sent and returned can be private, so it's forgotten once it's off the screen. */
export function callDetailsQuery(id: string) {
  return queryOptions({
    queryKey: callKeys.detail(id),
    queryFn: async () => unwrap(await getCallDetails({ data: { id } })),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  })
}

export const callUsageQuery = queryOptions({
  queryKey: callKeys.usage,
  queryFn: async () => unwrap(await getCallUsage()),
})

export const callSettingsQuery = queryOptions({
  queryKey: callKeys.settings,
  queryFn: async () => unwrap(await getCallSettings()),
  staleTime: 15_000,
})
