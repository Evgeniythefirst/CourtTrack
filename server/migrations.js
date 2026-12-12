import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

const MIGRATION_LOCK_KEY = 'courttrack:migrations:v1'

async function getMigrationFiles(migrationsDir) {
  const entries = await readdir(migrationsDir, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile() && /^\d+_[a-z0-9_-]+\.sql$/u.test(entry.name))
    .map((entry) => entry.name)
    .sort()
}

export async function runMigrations({ pool, migrationsDir }) {
  if (!pool || typeof pool.connect !== 'function') {
    throw new TypeError('A PostgreSQL pool is required.')
  }

  const client = await pool.connect()
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [MIGRATION_LOCK_KEY])
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `)

    const appliedResult = await client.query('SELECT version FROM schema_migrations')
    const applied = new Set(appliedResult.rows.map((row) => row.version))
    const migrationFiles = await getMigrationFiles(migrationsDir)

    for (const fileName of migrationFiles) {
      const version = basename(fileName, '.sql')
      if (applied.has(version)) continue

      const sql = await readFile(join(migrationsDir, fileName), 'utf8')
      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version])
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      }
    }

    return {
      applied: migrationFiles
        .filter((fileName) => !applied.has(basename(fileName, '.sql')))
        .map((fileName) => basename(fileName, '.sql')),
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [MIGRATION_LOCK_KEY]).catch(() => {})
    client.release()
  }
}
