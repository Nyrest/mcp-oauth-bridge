import { env } from 'cloudflare:workers'
import { gte, sql } from 'drizzle-orm'
import { z } from 'zod'
import { decrypt, encrypt } from './crypto'
import { getDb } from './db'
import { callLog, callSettings, callUsage } from './db/schema'
import type { CallDetails, CallOutcome, CallSettings, CallUsage, SavedText } from './types'

const day = 86_400_000
const chunk = 2048
const defaults: CallSettings = {
  record: true,
  details: false,
  days: 30,
  maxCalls: 100_000,
  maxMegabytes: 100,
  detailKilobytes: 32,
}

export async function readCallSettings(): Promise<CallSettings> {
  const { record, details, days, maxCalls, maxMegabytes, detailKilobytes } = callSettings
  const row = await getDb()
    .select({ record, details, days, maxCalls, maxMegabytes, detailKilobytes })
    .from(callSettings)
    .get()
  return row ?? defaults
}

async function retentionStart() {
  const { days } = await readCallSettings()
  return days === null ? null : Date.now() - days * day
}

export async function keptCalls() {
  const since = await retentionStart()
  return since === null ? undefined : gte(callLog.at, since)
}

export async function readCallUsage(): Promise<CallUsage> {
  const since = await retentionStart()
  const db = getDb()
  const { count, bytes } = callUsage
  // Exclude any newly expired prefix awaiting cleanup, just like listCalls.
  const row = await db
    .select({
      count:
        since === null
          ? count
          : sql<number>`count - (select count(*) from call_log where at < ${since})`,
      bytes:
        since === null
          ? bytes
          : sql<number>`bytes - (select coalesce(sum(size), 0) from call_log where at < ${since})`,
    })
    .from(callUsage)
    .get()
  return row ?? { count: 0, bytes: 0 }
}

// Both statements run in the writer's transaction. Re-read the active limits here
// so a concurrent settings change can't leave a writer using stale caps.
// Each row costs at least 200 bytes. That bounds the prefix we need to inspect
// even for a byte limit, and makes it empty for a write below both caps.
function trimBatch(db: D1Database, clear = false) {
  return [
    db.prepare(`
      with settings as (
        select days, max_calls, max_megabytes from call_settings
        union all
        select ${defaults.days}, ${defaults.maxCalls}, ${defaults.maxMegabytes}
        where not exists (select 1 from call_settings)
      ), limits as (
        select ? - days * ${day} as cutoff,
               case when ? then ${chunk} else coalesce(count - max_calls, 0) end as excess,
               coalesce(bytes - max_megabytes * 1000000, 0) as over_bytes
        from call_usage, settings
      ), oldest as (
        select at, id, size from call_log order by at, id
        limit (select case when exists (select 1 from call_log where at < cutoff) then ${chunk}
                           else min(${chunk}, max(0, excess, (over_bytes + 199) / 200)) end from limits)
      ), ranked as (
        select at, size, row_number() over by_age as position,
               sum(size) over by_age - size as prior_bytes
        from oldest window by_age as (order by at, id)
      )
      update call_usage set (count, bytes, trim_count) = (
        select count - count(*), bytes - coalesce(sum(size), 0), count(*)
        from ranked, limits
        where at < cutoff or position <= excess or prior_bytes < over_bytes
      )
    `).bind(Date.now(), Number(clear)),
    db.prepare(`
      delete from call_log where rowid in (
        select rowid from call_log order by at, id
        limit coalesce((select trim_count from call_usage), 0)
      )
    `),
  ]
}

async function finishTrim(deleted = chunk, clear = false) {
  const db = env.DB
  while (deleted === chunk) {
    const [, result] = await db.batch(trimBatch(db, clear))
    deleted = result.meta.changes
  }
}

export async function clearCallLog() {
  await finishTrim(chunk, true)
}

export async function expireCalls() {
  const db = env.DB
  const [, , result] = await db.batch([
    db.prepare(`replace into call_usage (id, count, bytes)
                select 1, count(*), coalesce(sum(size), 0) from call_log`),
    ...trimBatch(db),
  ])
  await finishTrim(result.meta.changes)
}

export async function saveCallSettings(settings: CallSettings) {
  const db = env.DB
  // Keep the old age filter in effect until even a multi-batch backlog is gone.
  const { days } = await readCallSettings()
  if (days !== null && (settings.days === null || settings.days > days)) {
    await finishTrim()
  }
  const [, , result] = await db.batch([
    db.prepare(`
      replace into call_settings (id, record, details, days, max_calls, max_megabytes, detail_kilobytes)
      values (1, ?, ?, ?, ?, ?, ?)
    `).bind(
      Number(settings.record),
      Number(settings.details),
      settings.days,
      settings.maxCalls,
      settings.maxMegabytes,
      settings.detailKilobytes,
    ),
    ...trimBatch(db),
  ])
  await finishTrim(result.meta.changes)
}

function binaryMarker(key: string, value: unknown, mimeType: unknown, limit: number) {
  if ((key !== 'data' && key !== 'blob') || typeof value !== 'string' || !value) {
    return null
  }
  // MCP image and audio blocks include a MIME type. For arbitrary arguments
  // and structured results, check for base64 before replacing ordinary text.
  if (typeof mimeType !== 'string') {
    if (value.length % 4 !== 0 && value.length <= 512) {
      return null
    }
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value.slice(0, limit))) {
      return null
    }
  }
  const mime = typeof mimeType === 'string' ? mimeType.slice(0, 100) : 'binary'
  return `[${mime}, ${value.length} characters]`
}

// Emit only the prefix we will keep, including for large arrays and long individual strings.
function preview(value: unknown, limit: number): SavedText {
  const buffer = new Uint8Array(limit)
  const encoder = new TextEncoder()
  let used = 0
  let shortened = false
  let full = false

  function append(part: string) {
    if (full) {
      shortened = true
      return
    }
    // encodeInto stops before a code point that doesn't fit. Don't fill the
    // remaining bytes with later punctuation when that happens.
    const { read, written } = encoder.encodeInto(part, buffer.subarray(used))
    used += written
    if (read < part.length) {
      shortened = true
    }
    full = read < part.length || used === limit
  }

  function write(item: unknown, depth: number) {
    if (full) {
      shortened = true
      return
    }
    if (depth > 128) {
      shortened = true
      append('"[…]"')
    } else if (typeof item === 'string') {
      append(JSON.stringify(item.slice(0, limit - used + 1)))
    } else if (Array.isArray(item)) {
      append('[')
      for (let index = 0; index < item.length && !full; index++) {
        if (index) {
          append(',')
        }
        if (!full) {
          write(item[index], depth + 1)
        }
      }
      append(']')
    } else if (item && typeof item === 'object') {
      const mimeType = 'mimeType' in item ? item.mimeType : undefined
      append('{')
      let first = true
      for (const key in item) {
        if (full) {
          break
        }
        const field: unknown = Object.getOwnPropertyDescriptor(item, key)?.value
        if (field === undefined) {
          continue
        }
        if (!first) {
          append(',')
        }
        first = false
        write(key, depth + 1)
        append(':')
        if (full) {
          break
        }
        const marker = binaryMarker(key, field, mimeType, limit)
        if (marker) {
          shortened = true
        }
        write(marker ?? field, depth + 1)
      }
      append('}')
    } else {
      append(JSON.stringify(item) ?? 'null')
    }
  }

  // A protocol error is already a message, not a JSON result.
  if (typeof value === 'string') {
    append(value)
  } else {
    write(value, 0)
  }
  return {
    text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(buffer.subarray(0, used)),
    shortened,
  }
}

async function seal(value: unknown, limit: number) {
  return encrypt(JSON.stringify(preview(value, limit)), 'call-details')
}

type Call = {
  startedAt: number
  ms?: number
  clientId: string | null
  upstream: { id: string; name: string } | null
  tool: string
  outcome: CallOutcome
  input: unknown
  output?: unknown
}

async function insertCall(
  call: Call,
  ms: number,
  id: string,
  inputEnc: string | null,
  outputEnc: string | null,
) {
  const db = env.DB
  const { clientId, upstream } = call
  const [, , , result] = await db.batch([
    db.prepare(`
      insert into call_log (id, at, client_id, app_name, upstream_id, server_name,
                            tool, outcome, ms, input_enc, output_enc)
      values (?, ?, ?, coalesce(nullif((select name from oauth_client where client_id = ?), ''), ?),
              ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      call.startedAt,
      clientId,
      clientId,
      clientId,
      upstream?.id ?? null,
      upstream?.name ?? null,
      call.tool,
      call.outcome,
      ms,
      inputEnc,
      outputEnc,
    ),
    db.prepare(`
      insert into call_usage (id, count, bytes) select 1, 1, size from call_log where id = ?
      on conflict(id) do update set count = count + 1, bytes = bytes + excluded.bytes
    `).bind(id),
    ...trimBatch(db),
  ])
  return result.meta.changes
}

export async function recordCall(call: Call) {
  try {
    const ms = call.ms ?? Date.now() - call.startedAt
    const settings = await readCallSettings()
    if (!settings.record) {
      return
    }

    const id = crypto.randomUUID()
    let deleted: number | undefined
    if (settings.details) {
      const limit = settings.detailKilobytes * 1000
      try {
        const [input, output] = await Promise.all([
          seal(call.input, limit),
          call.output === undefined ? null : seal(call.output, limit),
        ])
        deleted = await insertCall(call, ms, id, input, output)
      } catch {
        // Encryption or the D1 row limit can fail. Retry only the metadata.
      }
    }
    await finishTrim(deleted ?? (await insertCall(call, ms, id, null, null)))
  } catch {
    // oxlint-disable-next-line no-console -- never include credentials or call contents
    console.error(JSON.stringify({ event: 'call_log_failed' }))
  }
}

const savedText = z.object({ text: z.string(), shortened: z.boolean() })

async function openText(ciphertext: string | null) {
  if (ciphertext === null) {
    return null
  }
  const plain = await decrypt(ciphertext, 'call-details')
  if (plain === null) {
    return null
  }
  return savedText.parse(JSON.parse(plain))
}

export async function readDetails(row: {
  inputEnc: string | null
  outputEnc: string | null
}): Promise<CallDetails> {
  const [input, output] = await Promise.all([openText(row.inputEnc), openText(row.outputEnc)])
  return {
    input,
    output,
    unreadable: (row.inputEnc !== null && !input) || (row.outputEnc !== null && !output),
  }
}
