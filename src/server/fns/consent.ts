import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { z } from 'zod'
import { requireOwner } from '../middleware'
import { consentDetails, decideConsent } from '../oauth/consent'

const consent = z.object({ search: z.string().max(32_768) })

export const getConsentDetails = createServerFn({ method: 'GET' })
  .middleware([requireOwner])
  .validator(consent)
  .handler(({ data }) => consentDetails(getRequest(), data.search))

export const submitConsent = createServerFn({ method: 'POST' })
  .middleware([requireOwner])
  .validator(
    consent.extend({
      accept: z.boolean(),
      upstreamIds: z.array(z.string()).optional(),
    }),
  )
  .handler(({ data }) => decideConsent(getRequest(), data))
