import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { z } from 'zod'
import { requireOwner } from '../middleware'
import { connectedApps, disconnect, selectionInput, updateSelection } from '../oauth/connections'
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

export const disconnectApp = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(byClient)
  .handler(({ data }) => disconnect(data.clientId))
