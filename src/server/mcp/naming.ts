import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'

const reserved = new Set([
  'api',
  'auth',
  'oauth',
  'mcp',
  'settings',
  'apps',
  'setup',
  'sign-in',
  'well-known',
  'consent',
  'admin',
  'static',
  'assets',
])

export function slugError(slug: string) {
  if (!/^[a-z][a-z0-9-]{0,30}[a-z0-9]$/.test(slug)) {
    return 'slug_invalid'
  }
  if (reserved.has(slug)) {
    return 'slug_reserved'
  }
  return null
}

export function prefixName(slug: string, name: string) {
  return `${slug}__${name}`
}

export function prefixUri(slug: string, uri: string) {
  return `${slug}+${uri}`
}

type Meta = Tool['_meta']
const uiMeta = z.looseObject({ resourceUri: z.string() })

/** Rewrites MCP Apps UI resource links in a tool's `_meta` so they read back through the bridge. */
export function prefixUiMeta(slug: string, meta: Meta): Meta {
  if (!meta) {
    return meta
  }
  const next = { ...meta }
  const ui = uiMeta.safeParse(meta.ui)
  if (ui.success) {
    next.ui = { ...ui.data, resourceUri: prefixUri(slug, ui.data.resourceUri) }
  }
  // Older MCP Apps hosts read the flat key.
  if (typeof meta['ui/resourceUri'] === 'string') {
    next['ui/resourceUri'] = prefixUri(slug, meta['ui/resourceUri'])
  }
  return next
}

export function parsePrefix(value: string, separator: '__' | '+') {
  const index = value.indexOf(separator)
  if (index < 0) {
    return null
  }
  const slug = value.slice(0, index)
  const original = value.slice(index + separator.length)
  return !slugError(slug) && original ? { slug, original } : null
}
