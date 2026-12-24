export type ErrorCode =
  | 'unauthorized'
  | 'not_found'
  | 'owner_exists'
  | 'slug_taken'
  | 'slug_invalid'
  | 'slug_reserved'
  | 'invalid_url'
  | 'invalid_input'
  | 'app_details_needed'
  | 'sign_in_unavailable'

export type Result<T> = { ok: true; data: T } | { ok: false; code: ErrorCode }

type Counts = { tools: number; prompts: number; resources: number }

// 'token' covers servers without any sign-in too: the token is optional.
export type AuthType = 'token' | 'oauth'

export type UpstreamSignIn = {
  state: 'signed_out' | 'connected' | 'expired'
  // Set only when the owner entered their own app details.
  clientId: string | null
  hasClientSecret: boolean
}

export type UpstreamView = {
  id: string
  name: string
  slug: string
  url: string
  enabled: boolean
  authType: AuthType
  // Null unless authType is 'oauth'.
  signIn: UpstreamSignIn | null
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
  // Omit to keep the saved choice ('token' for a new server).
  authType?: AuthType
  // The owner's own app details. Omit to keep what is saved, or null to go back to automatic setup.
  // Omit `secret` to keep the saved one (only while `id` is unchanged); an empty string removes it.
  client?: { id: string; secret?: string } | null
}

/** How a server lets clients in, found by asking the server itself. */
export type SignInSupport =
  // `host` is where the owner will sign in, e.g. "github.com".
  | { kind: 'oauth'; setup: 'automatic' | 'manual'; host: string }
  | { kind: 'token' }
  | { kind: 'open' }
  | { kind: 'unknown' }

export type TestResult =
  | { ok: true; counts: Counts; serverName?: string }
  | { ok: false; reason: FailureReason }

export type FailureReason =
  | 'unreachable'
  | 'unauthorized'
  | 'signed_out'
  | 'not_mcp'
  | 'timeout'
  | 'unknown'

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
