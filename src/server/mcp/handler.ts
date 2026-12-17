import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { and, eq, sql } from 'drizzle-orm'
import { getAppSecret } from '../crypto'
import { getDb } from '../db'
import { upstream } from '../db/schema'
import { verifyMcpRequest } from '../mcp-auth'
import { createBridge, logFailure } from './bridge'
import { connectionDetails } from './credentials'
import { slugError } from './naming'
import { connectUpstream, failureReason } from './upstream-client'

function notFound() {
  return Response.json({ error: 'not_found' }, { status: 404 })
}

export async function handleMcp(request: Request, slug?: string) {
  if (!getAppSecret()) {
    return new Response('Service unavailable', { status: 503 })
  }
  const access = await verifyMcpRequest(
    request,
    slug === undefined ? { kind: 'unified' } : { kind: 'single', slug },
  )
  if (!('target' in access)) {
    return access
  }
  if (request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'POST' } })
  }
  const { target } = access
  if (target.kind === 'single' && slugError(target.slug)) {
    return notFound()
  }
  const selected =
    target.kind === 'single'
      ? eq(upstream.slug, target.slug)
      : sql`${upstream.id} IN (SELECT value FROM json_each(${JSON.stringify(target.upstreamIds)}))`
  const rows = await getDb()
    .select()
    .from(upstream)
    .where(and(eq(upstream.enabled, true), selected))
  if (target.kind === 'single' && rows.length === 0) {
    return notFound()
  }

  const attempts = await Promise.allSettled(
    rows.map(async (row) => {
      const details = await connectionDetails(row)
      if (!details) {
        logFailure(row.slug, 'connect', 'unreadable_credentials')
        return null
      }
      return { slug: row.slug, client: await connectUpstream(details) }
    }),
  )
  const sources = attempts.flatMap((attempt, index) => {
    if (attempt.status === 'fulfilled') {
      return attempt.value ? [attempt.value] : []
    }
    logFailure(rows[index].slug, 'connect', failureReason(attempt.reason))
    return []
  })

  try {
    // A transient failure must not change the names used to address healthy peers.
    const server = createBridge(sources, rows.length > 1)
    try {
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      })
      await server.connect(transport)
      return await transport.handleRequest(request)
    } finally {
      await server.close()
    }
  } finally {
    await Promise.allSettled(sources.map(({ client }) => client.close()))
  }
}
