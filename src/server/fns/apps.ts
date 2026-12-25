import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { z } from 'zod'
import { itemIdSchema, itemKindSchema } from '@/lib/disabled-items'
import { requireOwner } from '../middleware'
import {
  connectedApps,
  disconnect,
  selectionInput,
  updateAppItems,
  updateSelection,
} from '../oauth/connections'
import type { Result, ConnectedApp } from '../types'

const byClient = z.object({ clientId: z.string().min(1) })

export const listConnectedApps = createServerFn({ method: 'GET' })
  .middleware([requireOwner])
  .handler(async ({ context }): Promise<Result<ConnectedApp[]>> => ({
    ok: true,
    data: await connectedApps(new URL(getRequest().url).origin, context.user.id),
  }))

export const updateAppServers = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(byClient.extend({ upstreamIds: selectionInput }))
  .handler(({ data }) => updateSelection(data.clientId, data.upstreamIds))

export const setAppItemsEnabled = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(
    byClient.extend({
      upstreamId: z.string().min(1),
      kind: itemKindSchema,
      items: z.array(itemIdSchema).min(1).max(2000),
      enabled: z.boolean(),
    }),
  )
  .handler(({ data }) =>
    updateAppItems(data.clientId, data.upstreamId, data.kind, data.items, data.enabled),
  )

export const disconnectApp = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(byClient)
  .handler(({ data }) => disconnect(data.clientId))
