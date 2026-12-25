import type { AppDisabledItems, DisabledItems } from '@/lib/disabled-items'

export type { AppDisabledItems, DisabledItems, ItemKind } from '@/lib/disabled-items'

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
  // The address changed, so saved tokens and header values must be entered again.
  | 'credentials_needed'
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
  // The access the owner chose to ask for. Null uses what the server asks for.
  scope: string | null
}

export type UpstreamView = {
  id: string
  name: string
  slug: string
  url: string
  enabled: boolean
  disabledItems: DisabledItems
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
  // `scope` is a space-separated list. Omit it to keep the saved one; an empty string goes back to
  // what the server asks for.
  client?: { id: string; secret?: string; scope?: string } | null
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
  disabledItems: AppDisabledItems
}

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }
export type JsonObject = { [key: string]: Json }

/** What a server offers, read live from the server. Names and descriptions are the server's own words. */
export type ServerItems = {
  instructions?: string
  tools: ToolItem[]
  prompts: PromptItem[]
  resources: ResourceItem[]
  templates: TemplateItem[]
}
export type ToolItem = {
  name: string
  title?: string
  description?: string
  inputSchema: JsonObject
  outputSchema?: JsonObject
  // The server's own hints. Missing means it didn't say.
  readOnly?: boolean
  destructive?: boolean
}
export type PromptItem = {
  name: string
  title?: string
  description?: string
  arguments: { name: string; description?: string; required: boolean }[]
}
export type ResourceItem = {
  uri: string
  name: string
  title?: string
  description?: string
  mimeType?: string
  size?: number
}
export type TemplateItem = Omit<ResourceItem, 'uri' | 'size'> & { uriTemplate: string }

export type ResourceContent = { uri: string; mimeType?: string } & (
  | { text: string }
  // Base64.
  | { blob: string }
)
export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image' | 'audio'; data: string; mimeType: string }
  | { type: 'resource'; resource: ResourceContent }
  | { type: 'link'; uri: string; name: string; title?: string; description?: string }

/** The answer to one request made from a server's page. `rejected` carries the server's own message. */
export type ServerReply<T> =
  | { ok: true; ms: number; value: T }
  | { ok: false; ms: number; reason: FailureReason }
  | { ok: false; ms: number; reason: 'rejected'; detail: string }

export type ToolOutput = { isError: boolean; content: ContentBlock[]; structured?: JsonObject }
export type PromptOutput = {
  description?: string
  messages: { role: 'user' | 'assistant'; content: ContentBlock }[]
}

/** `error`: the tool reported a problem. `failed`: the bridge got no usable answer. */
export type CallOutcome = 'ok' | 'error' | 'failed' | 'canceled'
export type CallRecord = {
  id: string
  // When the call started.
  at: number
  // Null when the owner ran the tool on the server's page.
  app: string | null
  // The server's name at the time. Null if the app named a server it can't use.
  server: string | null
  // Without the server prefix.
  tool: string
  outcome: CallOutcome
  ms: number
  hasDetails: boolean
}
export type CallPage = { calls: CallRecord[]; next: string | null }
export type CallFilter = {
  // A client id, or 'owner' for calls made on a server's page.
  app?: string
  // An upstream id. Deleted servers keep theirs.
  server?: string
  // Everything except 'ok'.
  problems?: boolean
}
/** The apps and servers that appear in the log, for the filters. */
export type CallSources = {
  apps: { id: string; name: string }[]
  servers: { id: string; name: string }[]
}
export type SavedText = { text: string; shortened: boolean }
/** Null means it wasn't saved. `unreadable` means APP_SECRET changed since. */
export type CallDetails = { input: SavedText | null; output: SavedText | null; unreadable: boolean }
export type CallSettings = {
  record: boolean
  // Also save what was sent and what came back.
  details: boolean
  // The oldest records go first once any of these is passed. Null means no limit.
  days: number | null
  maxCalls: number | null
  maxMegabytes: number | null
  // For each input and each result. Longer ones are shortened.
  detailKilobytes: number
}
export const callLimits = {
  days: { min: 1, max: 3650 },
  maxCalls: { min: 1, max: 1_000_000 },
  maxMegabytes: { min: 1, max: 5000 },
  detailKilobytes: { min: 1, max: 256 },
} as const
export type CallUsage = { count: number; bytes: number }
