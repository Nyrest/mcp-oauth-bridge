import { createFileRoute } from '@tanstack/react-router'
import { handleMcp } from '@/server/mcp/handler'

function handle({ request, params }: { request: Request; params: { slug: string } }) {
  return handleMcp(request, params.slug)
}

export const Route = createFileRoute('/mcp/$slug')({
  server: { handlers: { POST: handle, GET: handle, DELETE: handle } },
})
