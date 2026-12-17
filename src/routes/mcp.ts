import { createFileRoute } from '@tanstack/react-router'
import { handleMcp } from '@/server/mcp/handler'

function handle({ request }: { request: Request }) {
  return handleMcp(request)
}

export const Route = createFileRoute('/mcp')({
  server: { handlers: { POST: handle, GET: handle, DELETE: handle } },
})
