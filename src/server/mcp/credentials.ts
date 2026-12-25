import { parseDisabledItems } from '@/lib/disabled-items'
import { z } from 'zod'
import { decrypt, encrypt } from '../crypto'
import type { upstream } from '../db/schema'
import type { UpstreamInput, UpstreamView } from '../types'
import { getAccessToken, getSignIn, renewAccessToken } from '../upstream-access'

export { validAddress } from './address'

export type SavedUpstream = typeof upstream.$inferSelect
type HeaderInput = NonNullable<UpstreamInput['headers']>
type HeadersMap = Record<string, string>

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
  input: Pick<UpstreamInput, 'url' | 'token' | 'headers' | 'authType'>,
  row?: SavedUpstream,
) {
  const authType = input.authType ?? row?.authType ?? 'token'
  if (row && new URL(input.url).href !== new URL(row.url).href) {
    if (
      (authType === 'token' && row.tokenEnc && input.token === undefined) ||
      (row.headersEnc && input.headers === undefined) ||
      input.headers?.some(({ value }) => value === null)
    ) {
      return 'credentials_needed' as const
    }
    // Only freshly supplied credentials may be used at a different address.
    row = undefined
  }
  let headersEnc = row?.headersEnc ?? null
  if (input.headers !== undefined) {
    const headers = mergeHeaders(await readHeaders(headersEnc), input.headers)
    if (!headers) {
      return null
    }
    headersEnc = input.headers.length ? await encrypt(JSON.stringify(headers)) : null
  }
  let tokenEnc = row?.tokenEnc ?? null
  if (authType === 'oauth') {
    tokenEnc = null
  } else if (input.token !== undefined) {
    tokenEnc = input.token ? await encrypt(input.token) : null
  }
  return { authType, tokenEnc, headersEnc }
}

export async function connectionDetails(
  row: Pick<SavedUpstream, 'url' | 'authType' | 'tokenEnc' | 'headersEnc'> & { id?: string },
) {
  const { id, url } = row
  if (row.authType === 'oauth') {
    const token = id && (await getAccessToken(id, url))
    if (!token || !id) {
      return 'signed_out' as const
    }
    const headers = await readHeaders(row.headersEnc)
    const renew = (rejected: string) => renewAccessToken(id, url, rejected)
    return headers && { url, token, headers, renew }
  }
  const [token, headers] = await Promise.all([
    row.tokenEnc ? decrypt(row.tokenEnc) : '',
    readHeaders(row.headersEnc),
  ])
  if (token === null || headers === null) {
    return null
  }
  return { url, token, headers }
}

export async function upstreamView(row: SavedUpstream, origin: string): Promise<UpstreamView> {
  const [headers, token, signIn] = await Promise.all([
    readHeaders(row.headersEnc),
    row.tokenEnc ? decrypt(row.tokenEnc) : '',
    row.authType === 'oauth' ? getSignIn(row.id) : null,
  ])
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    url: row.url,
    enabled: row.enabled,
    disabledItems: parseDisabledItems(row.disabledItems),
    authType: row.authType,
    signIn,
    hasToken: row.tokenEnc !== null,
    tokenUnreadable: token === null || headers === null,
    headerNames: Object.keys(headers ?? {}),
    status: row.lastCheckOk === null ? 'unknown' : row.lastCheckOk ? 'ok' : 'error',
    lastCheckedAt: row.lastCheckAt,
    counts: row.lastCheckCounts,
    mcpUrl: `${origin}/mcp/${row.slug}`,
  }
}
