import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { authClient } from '@/lib/auth-client'
import { getAuth } from '@/server/auth'
import { requireOwner } from '@/server/middleware'

const profile = createServerFn({ method: 'GET' })
  .middleware([requireOwner])
  .handler(({ context: { user } }) => ({ name: user.name, email: user.email }))

function summary(key: { id: string; name?: string | null; createdAt: Date }) {
  return { id: key.id, name: key.name, createdAt: new Date(key.createdAt).getTime() }
}

const passkeys = createServerFn({ method: 'GET' })
  .middleware([requireOwner])
  .handler(async () => {
    const request = getRequest()
    const auth = await getAuth(request)
    return (await auth.api.listPasskeys({ headers: request.headers })).map(summary)
  })

export const accountKeys = {
  all: ['account'] as const,
  profile: ['account', 'profile'] as const,
  passkeys: ['account', 'passkeys'] as const,
}
export const profileQuery = queryOptions({
  queryKey: accountKeys.profile,
  queryFn: () => profile(),
  staleTime: 60_000,
})
export const passkeysQuery = queryOptions({
  queryKey: accountKeys.passkeys,
  queryFn: async () => {
    if (import.meta.env.SSR) {
      return passkeys()
    }
    const result = await authClient.passkey.listUserPasskeys()
    if (result.error) {
      throw new Error('passkeys')
    }
    return result.data.map(summary)
  },
  staleTime: 15_000,
})
