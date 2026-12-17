import { oauthProviderAuthServerMetadata } from '@better-auth/oauth-provider'
import { createFileRoute } from '@tanstack/react-router'
import { getAuth } from '@/server/auth'
import { getAppSecret } from '@/server/crypto'

export const Route = createFileRoute('/.well-known/oauth-authorization-server')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!getAppSecret()) {
          return new Response(null, { status: 503 })
        }
        return oauthProviderAuthServerMetadata(await getAuth(request))(request)
      },
    },
  },
})
