import 'dotenv/config'
import { fileURLToPath } from 'node:url'
import { createPostgresPool } from './postgres.js'
import { runMigrations } from './migrations.js'

const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url))
const pool = createPostgresPool()

try {
  const result = await runMigrations({ pool, migrationsDir })
  console.info(`CourtTrack migrations complete. Applied: ${result.applied.length}`)
} finally {
  await pool.end()
}
