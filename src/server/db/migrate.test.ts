import { expect, it } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { applyMigrations, bundledMigrations } from './migrate'

it('creates the schema on an empty database and is safe to run again', async () => {
  const proxy = await getPlatformProxy<Env>({ persist: false, remoteBindings: false })
  try {
    const { DB } = proxy.env
    expect(bundledMigrations.length).toBeGreaterThan(0)

    await applyMigrations(DB, bundledMigrations)
    await applyMigrations(DB, bundledMigrations)
    await Promise.all([applyMigrations(DB, bundledMigrations), applyMigrations(DB, bundledMigrations)])

    const tables = await DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{
      name: string
    }>()
    const names = tables.results.map((row) => row.name)
    expect(names).toEqual(expect.arrayContaining(['user', 'upstream', 'd1_migrations']))

    const applied = await DB.prepare('SELECT name FROM d1_migrations').all<{ name: string }>()
    expect(applied.results.map((row) => row.name)).toEqual(bundledMigrations.map((m) => m.name))
  } finally {
    await proxy.dispose()
  }
}, 15_000)
