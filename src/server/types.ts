export type ErrorCode =
  | 'unauthorized'
  | 'not_found'
  | 'owner_exists'
  | 'slug_taken'
  | 'slug_invalid'
  | 'slug_reserved'
  | 'invalid_url'
  | 'invalid_input'

export type Result<T> = { ok: true; data: T } | { ok: false; code: ErrorCode }

type Counts = { tools: number; prompts: number; resources: number }

export type UpstreamView = {
  id: string
  name: string
  slug: string
  url: string
  enabled: boolean
  hasToken: boolean
  tokenUnreadable: boolean
  headerNames: string[]
  status: 'ok' | 'error' | 'unknown'
  lastCheckedAt: number | null
  counts: Counts | null
  mcpUrl: string
}

export type UpstreamInput = {
  name: string
  slug: string
  url: string
  // Omit to keep the saved token, or pass an empty string to remove it.
  token?: string
  // A null value retains the saved header value. Omitted names are removed.
  headers?: { name: string; value: string | null }[]
}

export type TestResult =
  | { ok: true; counts: Counts; serverName?: string }
  | { ok: false; reason: 'unreachable' | 'unauthorized' | 'not_mcp' | 'timeout' | 'unknown' }

export type McpAccess = {
  clientId: string
  target: { kind: 'unified'; upstreamIds: string[] } | { kind: 'single'; slug: string }
}

export type ConnectedApp = McpAccess & {
  name: string
  iconUrl: string | null
  connectedAt: number
  lastUsedAt: number | null
}
