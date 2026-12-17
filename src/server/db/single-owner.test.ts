import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { getAuth, hasOwner, signUpOwner } from '../auth'

const bindings = vi.hoisted(() => ({ APP_SECRET: 'test-only-secret'.repeat(3) }))
vi.mock('cloudflare:workers', () => ({ env: bindings }))

it('blocks public sign-up and allows only one owner in D1', async () => {
  const proxy = await getPlatformProxy<Env>({ persist: false, remoteBindings: false })
  try {
    const { DB } = proxy.env
    Object.assign(bindings, { DB })
    const sql = await readFile('migrations/0000_ambiguous_mimic.sql', 'utf-8')
    await DB.batch(
      sql.split('--> statement-breakpoint').map((statement) => DB.prepare(statement.trim())),
    )
    const request = new Request('https://bridge.example/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    const auth = await getAuth(request)
    expect((await auth.handler(request)).status).toBe(404)
    expect(await hasOwner()).toBe(false)
    const owner = { name: 'Owner', email: 'first@example.org', password: 'test password' }
    expect(await signUpOwner(request, owner)).toBeTruthy()
    expect(await hasOwner()).toBe(true)
    expect(await signUpOwner(request, { ...owner, email: 'other@example.org' })).toBeNull()
    await expect(
      DB.prepare(
        "INSERT INTO user (id, name, email) VALUES ('second', 'Another', 'second@example.org')",
      ).run(),
    ).rejects.toThrow(/single_owner/)
  } finally {
    await proxy.dispose()
  }
}, 15_000)
