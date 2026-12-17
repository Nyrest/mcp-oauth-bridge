import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '../db'
import { oauthResource, upstream } from '../db/schema'

export const scopes = ['mcp', 'offline_access']
const slug = z.string().regex(/^[a-z][a-z0-9-]{0,30}[a-z0-9]$/)

export function parseTarget(origin: string, params: URLSearchParams) {
  const resources = params.getAll('resource')
  if (resources.length > 1) {
    return null
  }
  const base = `${origin}/mcp`
  const resource = resources[0] ?? base
  if (resource === base) {
    return { kind: 'unified' } as const
  }
  if (!resource.startsWith(`${base}/`)) {
    return null
  }
  const parsed = slug.safeParse(resource.slice(base.length + 1))
  return parsed.success ? ({ kind: 'single', slug: parsed.data } as const) : null
}

export function protectedResource({ request }: { request: Request }) {
  const { origin, pathname } = new URL(request.url)
  const path = pathname.slice('/.well-known/oauth-protected-resource'.length) || '/mcp'
  const resource = origin + path
  if (!parseTarget(origin, new URLSearchParams({ resource }))) {
    return new Response(null, { status: 404 })
  }
  return Response.json(
    {
      resource,
      authorization_servers: [origin],
      scopes_supported: scopes,
      bearer_methods_supported: ['header'],
    },
    { headers: { 'Access-Control-Allow-Origin': '*' } },
  )
}

// The provider looks up RFC 8707 resources in D1 before showing its login page.
// Never seed arbitrary URLs from an authorization request.
export async function prepareAuthorization(request: Request) {
  const url = new URL(request.url)
  const target = parseTarget(url.origin, url.searchParams)
  if (!target) {
    return null
  }
  const db = getDb()
  if (target.kind === 'single') {
    const [server] = await db
      .select({ id: upstream.id })
      .from(upstream)
      .where(and(eq(upstream.slug, target.slug), eq(upstream.enabled, true)))
    if (!server) {
      return null
    }
  } else {
    // Even clients omitting resource must receive a token bound to /mcp.
    url.searchParams.set('resource', `${url.origin}/mcp`)
  }
  const identifier =
    target.kind === 'single' ? `${url.origin}/mcp/${target.slug}` : `${url.origin}/mcp`
  await db
    .insert(oauthResource)
    .values({
      id: crypto.randomUUID(),
      identifier,
      name: identifier,
      createdAt: new Date(),
    })
    .onConflictDoNothing()
  return new Request(url, request)
}
