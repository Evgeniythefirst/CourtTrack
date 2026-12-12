import pg from 'pg'

const { Pool } = pg

const DEFAULT_POOL_OPTIONS = {
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
}

export function getDatabaseUrl(environment = process.env) {
  const value = environment.DATABASE_URL?.trim()
  if (!value) throw new Error('DATABASE_URL is required for PostgreSQL storage.')
  return value
}

export function createPostgresPool(environment = process.env, PoolClass = Pool) {
  const pool = new PoolClass({
    ...DEFAULT_POOL_OPTIONS,
    connectionString: getDatabaseUrl(environment),
  })

  // Never log the connection error object: it may contain connection details.
  pool.on?.('error', () => {})
  return pool
}

export { DEFAULT_POOL_OPTIONS }
