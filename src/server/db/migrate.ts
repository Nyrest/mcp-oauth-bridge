export interface Migration {
  name: string
  sql: string
}

// Same table Wrangler uses, so `wrangler d1 migrations apply` and this runner agree on what is applied.
const TRACKING_TABLE = `CREATE TABLE IF NOT EXISTS d1_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`

const files = import.meta.glob<string>('../../../migrations/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
})

export const bundledMigrations: Migration[] = Object.entries(files)
  .map(([path, sql]) => ({ name: path.slice(path.lastIndexOf('/') + 1), sql }))
  .sort((a, b) => a.name.localeCompare(b.name))

function statements(sql: string) {
  return sql
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean)
}

async function pending(db: D1Database, migrations: Migration[]) {
  const { results } = await db.prepare('SELECT name FROM d1_migrations').all<{ name: string }>()
  const applied = new Set(results.map((row) => row.name))
  return migrations.filter((migration) => !applied.has(migration.name))
}

/** Applies any migrations the database doesn't have yet. Each migration runs in one atomic batch. */
export async function applyMigrations(db: D1Database, migrations: Migration[]) {
  await db.prepare(TRACKING_TABLE).run()
  for (const migration of await pending(db, migrations)) {
    try {
      await db.batch([
        ...statements(migration.sql).map((statement) => db.prepare(statement)),
        db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(migration.name),
      ])
      // oxlint-disable-next-line no-console -- Workers structured logging
      console.log(JSON.stringify({ event: 'migration_applied', name: migration.name }))
    } catch (error) {
      // Another isolate may have applied it at the same moment; only fail if it's still missing.
      const stillPending = await pending(db, [migration])
      if (stillPending.length > 0) {
        throw error
      }
    }
  }
}

let ready: Promise<void> | undefined

/** Runs bundled migrations once per isolate, so a fresh deploy works even if the build skipped them. */
export function ensureMigrated(db: D1Database) {
  ready ??= applyMigrations(db, bundledMigrations).catch((error: unknown) => {
    ready = undefined
    // oxlint-disable-next-line no-console -- Workers structured logging
    console.error(JSON.stringify({ event: 'migration_failed', error: String(error) }))
    throw error
  })
  return ready
}
