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

export function parsePrefix(value: string, separator: '__' | '+') {
  const index = value.indexOf(separator)
  if (index < 0) {
    return null
  }
  const slug = value.slice(0, index)
  const original = value.slice(index + separator.length)
  return !slugError(slug) && original ? { slug, original } : null
}
