import { DurableObject } from 'cloudflare:workers'
import { OAuthTokensSchema } from '@modelcontextprotocol/sdk/shared/auth.js'
import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { encrypt, randomState } from './crypto'
import { getDb } from './db'
import { ensureMigrated } from './db/migrate'
import { upstream, upstreamOAuth } from './db/schema'
import {
  AppDetailsNeededError,
  beginAuthorization,
  clientSchema,
  serverSchema,
  exchangeCode,
  PermanentOAuthError,
  refreshTokens,
} from './mcp/oauth-client'
import type { OAuthClient, OAuthServer, OAuthTokens } from './mcp/oauth-client'
import type { Result, UpstreamInput } from './types'
import { openRecord } from './upstream-access'
import { clearStorage, removeServer, sameSecret, saveSettings } from './upstream-settings'

const pendingSchema = z.object({
  state: z.string(),
  session: z.string(),
  url: z.string(),
  origin: z.string(),
  expiresAt: z.number(),
  server: serverSchema,
  client: clientSchema,
  verifier: z.string(),
})

export type Callback = {
  state: string
  session: string
  origin: string
  code?: string
  iss?: string
  error?: string
}

const retryMinutes = [1, 5, 15, 30, 60]

function retryDelay(retries: number) {
  return retryMinutes[Math.min(retries - 1, retryMinutes.length - 1)] * 60_000
}

function refreshAt(tokens: OAuthTokens, expiresAt: number) {
  if (!tokens.refresh_token) {
    return expiresAt
  }
  const lifetime = (tokens.expires_in ?? 0) * 1000
  const margin = Math.min(600_000, Math.max(60_000, lifetime * 0.2))
  return Math.max(expiresAt - lifetime + 30_000, expiresAt - margin)
}

function load(id: string) {
  return getDb()
    .select({ upstream, auth: upstreamOAuth })
    .from(upstream)
    .leftJoin(upstreamOAuth, eq(upstream.id, upstreamOAuth.upstreamId))
    .where(eq(upstream.id, id))
    .get()
}

function resetCheck(id: string) {
  return getDb().update(upstream).set({ lastCheckOk: null }).where(eq(upstream.id, id))
}

export class UpstreamAuth extends DurableObject<Env> {
  #tail = Promise.resolve()

  // Input gates reopen during external fetches. Serialize the whole job, including D1 writes.
  #run<T>(job: (id: string) => Promise<T>): Promise<T> {
    const result = this.#tail.then(async () => {
      await ensureMigrated(this.env.DB)
      const id = this.ctx.id.name
      if (!id) {
        throw new Error('Expected a named upstream')
      }
      return job(id)
    })
    this.#tail = result.then(
      () => {},
      () => {},
    )
    return result
  }

  save(data: UpstreamInput, create: boolean) {
    return this.#run((id) => saveSettings(id, data, create, this.ctx.storage))
  }

  clear() {
    return this.#run((id) => removeServer(id, this.ctx.storage))
  }

  start(origin: string, session: string) {
    return this.#run(async (id): Promise<Result<{ url: string }>> => {
      const row = await load(id)
      if (!row) {
        return { ok: false, code: 'not_found' }
      }
      if (row.upstream.authType !== 'oauth') {
        return { ok: false, code: 'invalid_input' }
      }
      const auth = row.auth
      if (!auth) {
        return { ok: false, code: 'sign_in_unavailable' }
      }
      const saved = await openRecord(auth.clientEnc, clientSchema)
      if (auth.clientEnc && !saved) {
        return { ok: false, code: 'sign_in_unavailable' }
      }
      const state = id + '.' + randomState()
      try {
        const { url, client, server, verifier } = await beginAuthorization(
          row.upstream.url,
          origin,
          state,
          saved,
        )
        const pending: z.infer<typeof pendingSchema> = {
          state,
          session,
          origin,
          url: row.upstream.url,
          expiresAt: Date.now() + 600_000,
          client,
          server,
          verifier,
        }
        const db = getDb()
        await db.batch([
          db
            .update(upstreamOAuth)
            .set({
              // Preserve the active client's metadata for refresh during reauthorization.
              clientEnc: auth.tokensEnc ? auth.clientEnc : await encrypt(JSON.stringify(client)),
              pendingEnc: await encrypt(JSON.stringify(pending)),
            })
            .where(eq(upstreamOAuth.upstreamId, id)),
          resetCheck(id),
        ])
        return { ok: true, data: { url } }
      } catch (error) {
        if (error instanceof AppDetailsNeededError) {
          return { ok: false, code: 'app_details_needed' }
        }
        return { ok: false, code: 'sign_in_unavailable' }
      }
    })
  }

  finish(input: Callback) {
    return this.#run(async (id): Promise<'done' | 'failed' | 'canceled'> => {
      const row = await load(id)
      const pendingEnc = row?.auth?.pendingEnc
      if (row?.upstream.authType !== 'oauth' || !pendingEnc) {
        return 'failed'
      }
      const flow = await openRecord(pendingEnc, pendingSchema)
      if (
        !flow ||
        !sameSecret(flow.state, input.state) ||
        !sameSecret(flow.session, input.session) ||
        flow.origin !== input.origin ||
        flow.url !== row.upstream.url
      ) {
        return 'failed'
      }

      // Consume before exchanging. Even a failed exchange cannot be replayed.
      const db = getDb()
      const [consumed] = await db
        .update(upstreamOAuth)
        .set({ pendingEnc: null })
        .where(and(eq(upstreamOAuth.upstreamId, id), eq(upstreamOAuth.pendingEnc, pendingEnc)))
        .returning({ id: upstreamOAuth.upstreamId })
      if (!consumed || flow.expiresAt <= Date.now()) {
        return 'failed'
      }
      const { server, client, verifier } = flow
      if (input.iss === undefined ? server.issuerRequired : input.iss !== server.issuer) {
        return 'failed'
      }
      if (input.error !== undefined) {
        return input.error === 'access_denied' ? 'canceled' : 'failed'
      }
      if (!input.code) {
        return 'failed'
      }
      try {
        const tokens = await exchangeCode(server, client, input.code, verifier)
        const current = await load(id)
        if (current?.upstream.url !== flow.url || current.upstream.authType !== 'oauth') {
          return 'failed'
        }
        const saved = await this.#store(id, tokens, { server, client })
        return saved ? 'done' : 'failed'
      } catch {
        return 'failed'
      }
    })
  }

  async #store(
    id: string,
    tokens: OAuthTokens,
    source: string | { server: OAuthServer; client: OAuthClient },
  ) {
    const expiresAt = tokens.expires_in === undefined ? null : Date.now() + tokens.expires_in * 1000
    const db = getDb()
    const write = db
      .update(upstreamOAuth)
      .set({
        status: 'connected',
        retries: 0,
        expiresAt,
        tokensEnc: await encrypt(JSON.stringify(tokens)),
        ...(typeof source !== 'string' && {
          server: source.server,
          clientEnc: await encrypt(JSON.stringify(source.client)),
        }),
      })
      .where(
        and(
          eq(upstreamOAuth.upstreamId, id),
          typeof source === 'string' ? eq(upstreamOAuth.tokensEnc, source) : undefined,
        ),
      )
      .returning({ id: upstreamOAuth.upstreamId })
    const updated =
      typeof source === 'string' ? await write : (await db.batch([write, resetCheck(id)]))[0]
    if (!updated.length) {
      return false
    }
    if (expiresAt === null) {
      await this.ctx.storage.deleteAlarm()
    } else {
      await this.ctx.storage.setAlarm(Math.max(Date.now(), refreshAt(tokens, expiresAt)))
    }
    return true
  }

  renew(rejected?: string, url?: string) {
    const renewal = this.#run((id) => this.#renew(id, false, rejected, url))
    // Keep the queued renewal alive even if the caller's connect deadline expires.
    this.ctx.waitUntil(this.#tail)
    return renewal
  }

  async alarm() {
    await this.#run((id) => this.#renew(id, true))
  }

  async #renew(
    id: string,
    alarm: boolean,
    rejected?: string,
    url?: string,
  ): Promise<string | null> {
    const row = await load(id)
    const auth = row?.auth
    const storage = this.ctx.storage
    if (!auth || row.upstream.authType !== 'oauth') {
      await clearStorage(storage)
      return null
    }
    if (url && row.upstream.url !== url) {
      return null
    }
    const { clientEnc, tokensEnc, server, expiresAt, retries } = auth
    const tokens = await openRecord(tokensEnc, OAuthTokensSchema)
    const client = await openRecord(clientEnc, clientSchema)
    if (!tokens || !tokensEnc || !client || !server || auth.status !== 'connected') {
      await storage.deleteAlarm()
      return null
    }
    const now = Date.now()
    const refused = rejected !== undefined && sameSecret(tokens.access_token, rejected)
    const valid = !refused && (expiresAt === null || expiresAt > now)
    const due = expiresAt === null ? null : refreshAt(tokens, expiresAt)
    if (!alarm) {
      // Don't turn a burst of requests into a refresh loop for short-lived tokens.
      if (
        valid &&
        (expiresAt === null || expiresAt > now + 30_000 || (due !== null && due > now))
      ) {
        return tokens.access_token
      }
      if (retries) {
        const retryAt = await storage.getAlarm()
        // Pending sign-ins also change updatedAt. Only the alarm tracks the last failure.
        if (retryAt !== null && (valid || now - (retryAt - retryDelay(retries)) < 30_000)) {
          return valid ? tokens.access_token : null
        }
      }
    }
    // A queued alarm may belong to a token that was just replaced.
    if (alarm && !retries && (due === null || due > now)) {
      if (due !== null) {
        await storage.setAlarm(due)
      }
      return null
    }
    const condition = and(eq(upstreamOAuth.upstreamId, id), eq(upstreamOAuth.tokensEnc, tokensEnc))
    const db = getDb()
    if (tokens.refresh_token) {
      let fresh: OAuthTokens | undefined
      try {
        fresh = await refreshTokens(server, client, tokens.refresh_token)
      } catch (error) {
        if (!(error instanceof PermanentOAuthError)) {
          const [updated] = await db
            .update(upstreamOAuth)
            .set({ retries: retries + 1 })
            .where(condition)
            .returning({ id: upstreamOAuth.upstreamId })
          if (!updated) {
            return null
          }
          await storage.setAlarm(Date.now() + retryDelay(retries + 1))
          return valid && (expiresAt === null || expiresAt > Date.now())
            ? tokens.access_token
            : null
        }
      }
      if (fresh) {
        return (await this.#store(id, fresh, tokensEnc)) ? fresh.access_token : null
      }
    }
    await db
      .update(upstreamOAuth)
      .set({
        status: 'expired',
        tokensEnc: null,
        expiresAt: null,
        retries: 0,
      })
      .where(condition)
    await storage.deleteAlarm()
    return null
  }
}
