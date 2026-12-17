import { z } from 'zod'
import { decrypt, encrypt } from '../crypto'
import type { upstream } from '../db/schema'
import type { UpstreamInput, UpstreamView } from '../types'

export type SavedUpstream = typeof upstream.$inferSelect
type HeaderInput = NonNullable<UpstreamInput['headers']>
type HeadersMap = Record<string, string>

export function validAddress(address: string) {
  if (!/^https?:\/\//i.test(address) || !URL.canParse(address)) {
    return false
  }
  const { protocol, hostname, username, password, hash } = new URL(address)
  return (
    !username &&
    !password &&
    !hash &&
    (protocol === 'https:' || (protocol === 'http:' && hostname === 'localhost'))
  )
}

async function readHeaders(ciphertext?: string | null): Promise<HeadersMap | null> {
  if (!ciphertext) {
    return {}
  }
  const plain = await decrypt(ciphertext)
  if (plain === null) {
    return null
  }
  try {
    return z.record(z.string(), z.string()).parse(JSON.parse(plain))
  } catch {
    return null
  }
}

function mergeHeaders(saved: HeadersMap | null, input: HeaderInput) {
  const previous = new Map(Object.entries(saved ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
  const headers = new Map<string, string>()
  const seen = new Set<string>()
  for (const { name, value } of input) {
    const key = name.toLowerCase()
    const resolved = value ?? previous.get(key)
    if (seen.has(key) || resolved === undefined) {
      return null
    }
    seen.add(key)
    headers.set(name, resolved)
  }
  return Object.fromEntries(headers)
}

export async function savedCredentials(
  input: Pick<UpstreamInput, 'token' | 'headers'>,
  row?: SavedUpstream,
) {
  let headersEnc = row?.headersEnc ?? null
  if (input.headers !== undefined) {
    const headers = mergeHeaders(await readHeaders(headersEnc), input.headers)
    if (!headers) {
      return null
    }
    headersEnc = input.headers.length ? await encrypt(JSON.stringify(headers)) : null
  }
  let tokenEnc = row?.tokenEnc ?? null
  if (input.token !== undefined) {
    tokenEnc = input.token ? await encrypt(input.token) : null
  }
  return { tokenEnc, headersEnc }
}

export async function connectionDetails(
  row: Pick<SavedUpstream, 'url' | 'tokenEnc' | 'headersEnc'>,
) {
  const [token, headers] = await Promise.all([
    row.tokenEnc ? decrypt(row.tokenEnc) : '',
    readHeaders(row.headersEnc),
  ])
  if (token === null || headers === null) {
    return null
  }
  return { url: row.url, token, headers }
}

export async function upstreamView(row: SavedUpstream, origin: string): Promise<UpstreamView> {
  const [headers, token] = await Promise.all([
    readHeaders(row.headersEnc),
    row.tokenEnc ? decrypt(row.tokenEnc) : '',
  ])
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    url: row.url,
    enabled: row.enabled,
    hasToken: row.tokenEnc !== null,
    tokenUnreadable: token === null || headers === null,
    headerNames: Object.keys(headers ?? {}),
    status: row.lastCheckOk === null ? 'unknown' : row.lastCheckOk ? 'ok' : 'error',
    lastCheckedAt: row.lastCheckAt,
    counts: row.lastCheckCounts,
    mcpUrl: `${origin}/mcp/${row.slug}`,
  }
}
