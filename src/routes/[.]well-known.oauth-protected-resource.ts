import { createFileRoute } from '@tanstack/react-router'
import { protectedResource } from '@/server/oauth/resources'

export const Route = createFileRoute('/.well-known/oauth-protected-resource')({
  server: { handlers: { GET: protectedResource } },
})
