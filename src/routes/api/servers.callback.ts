import { createFileRoute } from '@tanstack/react-router'
import { signInCallback } from '@/server/upstream-callback'

export const Route = createFileRoute('/api/servers/callback')({
  server: { handlers: { GET: ({ request }) => signInCallback(request) } },
})
