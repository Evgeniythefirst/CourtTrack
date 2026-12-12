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

  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL URL.')
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) {
    throw new Error('DATABASE_URL must be a valid PostgreSQL URL.')
  }

  return value
}

export function getSafePostgresErrorDetails(error) {
  const name = typeof error?.name === 'string' && /^[A-Za-z0-9_.-]{1,64}$/u.test(error.name)
    ? error.name
    : 'Error'
  const code = typeof error?.code === 'string' && /^[A-Za-z0-9_.-]{1,32}$/u.test(error.code)
    ? error.code
    : undefined
  const candidatePostgresCode = error?.postgresCode ?? error?.code
  const postgresCode = typeof candidatePostgresCode === 'string' && /^[0-9A-Z]{5}$/u.test(candidatePostgresCode)
    ? candidatePostgresCode
    : undefined
  return { name, code, postgresCode }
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
