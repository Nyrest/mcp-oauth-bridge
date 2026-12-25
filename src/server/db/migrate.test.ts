import { expect, it } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { applyMigrations, bundledMigrations } from './migrate'

it('creates the schema on an empty database and is safe to run again', async () => {
  const proxy = await getPlatformProxy<Env>({ persist: false, remoteBindings: false })
  try {
    const { DB } = proxy.env
    expect(bundledMigrations.length).toBeGreaterThanOrEqual(3)

    await applyMigrations(DB, bundledMigrations.slice(0, 1))
    await DB.prepare(
      "INSERT INTO upstream (id, name, slug, url, token_enc, created_at, updated_at) VALUES ('old', 'Old', 'old', 'https://old.test', 'ciphertext', 1, 1)",
    ).run()
    await applyMigrations(DB, bundledMigrations.slice(0, 2))
    await DB.prepare(
      "INSERT INTO upstream (id, name, slug, url, auth_type, created_at, updated_at) VALUES ('other', 'Other', 'other', 'https://other.test', 'oauth', 2, 2)",
    ).run()
    await DB.prepare(
      "INSERT INTO upstream_oauth (upstream_id, status, tokens_enc, updated_at) VALUES ('other', 'connected', 'encrypted', 2)",
    ).run()
    await applyMigrations(DB, bundledMigrations)
    expect(
      await DB.prepare("SELECT auth_type, token_enc FROM upstream WHERE id = 'old'").first(),
    ).toEqual({ auth_type: 'token', token_enc: 'ciphertext' })
    expect(
      await DB.prepare(
        "SELECT status, tokens_enc FROM upstream_oauth WHERE upstream_id = 'other'",
      ).first(),
    ).toEqual({ status: 'connected', tokens_enc: 'encrypted' })
    await applyMigrations(DB, bundledMigrations)
    await Promise.all([
      applyMigrations(DB, bundledMigrations),
      applyMigrations(DB, bundledMigrations),
    ])

    const tables = await DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{
      name: string
    }>()
    const names = tables.results.map((row) => row.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'user',
        'upstream',
        'upstream_oauth',
        'call_log',
        'call_settings',
        'call_usage',
        'd1_migrations',
      ]),
    )

    const applied = await DB.prepare('SELECT name FROM d1_migrations').all<{ name: string }>()
    expect(applied.results.map((row) => row.name)).toEqual(bundledMigrations.map((m) => m.name))
  } finally {
    await proxy.dispose()
  }
}, 15_000)
