import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { listServerItems } from '@/server/fns/explore'
import type { Result, ServerReply } from '@/server/types'
import { unwrap, upstreamKeys } from './bridge'

export const itemKeys = {
  all: ['server-items'] as const,
  detail: (id: string) => [...itemKeys.all, id] as const,
}

/** What a server offers right now. Asking also updates its saved status and counts. */
export function itemsQuery(id: string) {
  return queryOptions({
    queryKey: itemKeys.detail(id),
    queryFn: async ({ client, signal }) => {
      const reply = unwrap(await listServerItems({ data: { id }, signal }))
      void client.invalidateQueries({ queryKey: upstreamKeys.all })
      return reply
    },
    // Asking wakes the server up, so don't repeat it on every visit. Do repeat a failed try.
    staleTime: (query) => (query.state.data?.ok ? 5 * 60_000 : 0),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  })
}

/** Sends one request to a server, and lets the owner stop waiting for it. */
export function useRequest<Input, Output>(
  send: (input: Input, signal: AbortSignal) => Promise<Result<ServerReply<Output>>>,
) {
  const client = useQueryClient()
  const controller = useRef<AbortController>(null)
  const [stopped, setStopped] = useState(false)
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: async (input: Input) => {
      const current = new AbortController()
      controller.current = current
      return unwrap(await send(input, current.signal))
    },
    onMutate: () => setStopped(false),
    onSuccess: async (reply) => {
      if (!reply.ok && reply.reason === 'signed_out') {
        await client.invalidateQueries({ queryKey: upstreamKeys.all })
      }
    },
  })
  return {
    run: mutation.mutate,
    stop: () => {
      // Forget the request first, so stopping isn't reported as a failure.
      mutation.reset()
      controller.current?.abort()
      setStopped(true)
    },
    stopped,
    pending: mutation.isPending,
    reply: mutation.data,
    error: mutation.error,
  }
}
