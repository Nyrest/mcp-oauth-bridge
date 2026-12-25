import { z } from 'zod'
import { validAddress } from '@/server/mcp/address'
import { slugError } from '@/server/mcp/naming'
import type { Json, JsonObject } from '@/server/types'
import { shortName } from './short-name'

export type ImportEntry = {
  name: string
  url: string
  token?: string
  headers: { name: string; value: string }[]
  // `local`: runs as a program on the owner's computer. `address`: not an address the bridge accepts.
  problem?: 'local' | 'address'
  // The file has a stand-in such as ${API_KEY} where a value belongs.
  incomplete: boolean
  // Turned off in the file.
  off: boolean
}

const text = z.string().optional().catch(undefined)
const texts = z.record(z.string(), z.coerce.string()).catch({})
const server = z.looseObject({
  // Apps disagree on the name of the address.
  url: text,
  serverUrl: text,
  httpUrl: text,
  headers: texts,
  // Usually a program with separate arguments. Some apps use one list for both.
  command: z.union([z.string(), z.array(z.string())]).optional().catch(undefined),
  args: z.array(z.coerce.string()).catch([]),
  env: texts,
  disabled: z.boolean().catch(false),
  enabled: z.boolean().catch(true),
})
const group = z.record(z.string(), z.json())
// Claude, Cursor and most others; VS Code; Zed; opencode.
const groupNames = ['mcpServers', 'servers', 'context_servers', 'mcp']

const string = String.raw`("(?:\\.|[^"\\])*")`
const comments = new RegExp(string + String.raw`|//[^\n]*|/\*[\s\S]*?\*/`, 'g')
const trailingCommas = new RegExp(string + String.raw`|,(?=\s*[}\]])`, 'g')

const keepStrings = (_: string, kept?: string) => kept ?? ''

function readJson(source: string): Json | undefined {
  const json = source
    .replaceAll(comments, keepStrings)
    .replaceAll(trailingCommas, keepStrings)
    .trim()
    .replace(/,$/, '')
  // People also copy a single server out of the middle of a file.
  for (const candidate of [json, `{${json}}`]) {
    try {
      return z.json().parse(JSON.parse(candidate))
    } catch {
      // Try the next reading.
    }
  }
  return undefined
}

function findServers(value?: Json): JsonObject | null {
  const root = group.safeParse(value).data
  if (!root) {
    return null
  }
  for (const name of groupNames) {
    const found = group.safeParse(root[name]).data
    if (found) {
      // VS Code settings and some others nest the group once more.
      return findServers(found) ?? found
    }
  }
  const looksLikeServer = (item: Json) => {
    const fields = group.safeParse(item).data
    return Boolean(
      fields && ['url', 'serverUrl', 'httpUrl', 'command'].some((key) => key in fields),
    )
  }
  return Object.values(root).some(looksLikeServer) ? root : null
}

/** Many files reach a remote server through the `mcp-remote` program. Use its address directly. */
function throughProgram(command: string[]) {
  const start = command.findIndex((part) => /(^|\/)mcp-remote(@|$)/.test(part))
  const url = start < 0 ? undefined : command.slice(start).find((part) => /^https?:/i.test(part))
  if (!url) {
    return null
  }
  const headers: [string, string][] = command.flatMap((part, index) => {
    const line = part === '--header' ? command[index + 1] : undefined
    const colon = line?.indexOf(':') ?? -1
    return line && colon > 0 ? [[line.slice(0, colon).trim(), line.slice(colon + 1).trim()]] : []
  })
  return { url, headers }
}

const standIn = /\$\{|\{env:|<[^>]+>|\byour[_-]/i

function toEntry(name: string, value: Json): ImportEntry | null {
  const row = server.safeParse(value).data
  if (!row) {
    return null
  }
  const program = [row.command ?? [], row.args].flat()
  const remote = throughProgram(program)
  const fill = (part: string) =>
    part.replaceAll(/\$\{(\w+)\}/g, (all, key: string) => row.env[key] ?? all)
  const url = fill(row.url ?? row.serverUrl ?? row.httpUrl ?? remote?.url ?? '').trim()
  if (!url && !program.length) {
    return null
  }
  const all = [...Object.entries(row.headers), ...(remote?.headers ?? [])].map(([key, part]) => ({
    name: key.trim(),
    value: fill(part).trim(),
  }))
  const complete = all.filter((header) => header.value && !standIn.test(header.value))
  const bearer = complete.find(
    (header) => header.name.toLowerCase() === 'authorization' && /^bearer\s+\S/i.test(header.value),
  )
  return {
    name: name.trim() || url,
    url,
    token: bearer?.value.replace(/^bearer\s+/i, ''),
    headers: complete.filter((header) => header !== bearer),
    problem: !url ? 'local' : standIn.test(url) || !validAddress(url) ? 'address' : undefined,
    incomplete: complete.length < all.length,
    off: row.disabled || !row.enabled,
  }
}

/** Reads the servers in an app's `mcp.json`. Null when the text isn't one. */
export function readServers(source: string): ImportEntry[] | null {
  const found = findServers(readJson(source))
  if (!found) {
    return null
  }
  const entries = Object.entries(found).flatMap(([name, value]) => toEntry(name, value) ?? [])
  return entries.length ? entries : null
}

/** Picks a free short name, and marks it as used. */
export function freeSlug(name: string, used: Set<string>) {
  const wanted = shortName(name)
  const base = slugError(wanted) ? shortName('server-' + wanted) : wanted
  let slug = base
  for (let count = 2; used.has(slug); count += 1) {
    const end = '-' + count
    slug = base.slice(0, 32 - end.length).replace(/-$/, '') + end
  }
  used.add(slug)
  return slug
}
