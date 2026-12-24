import { createFileRoute } from '@tanstack/react-router'
import { clientMetadata } from '@/server/mcp/oauth-client'

export const Route = createFileRoute('/oauth/client-metadata.json')({
  server: {
    handlers: {
      GET: ({ request }) => Response.json(clientMetadata(new URL(request.url).origin)),
    },
  },
})
