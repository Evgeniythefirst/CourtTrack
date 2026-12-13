import pg from 'pg'

const { Pool } = pg

const DEFAULT_POOL_OPTIONS = {
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
}

const DEFAULT_POOL_ACQUIRE_TIMEOUT_MS = 5_000

export class PostgresPoolAcquireTimeoutError extends Error {
  constructor(timeoutMs) {
    super(`Timed out waiting for a PostgreSQL client after ${timeoutMs} ms.`)
    this.name = 'PostgresPoolAcquireTimeoutError'
    this.code = 'PG_POOL_ACQUIRE_TIMEOUT'
  }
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

export async function acquirePostgresClient(
  pool,
  timeoutMs = DEFAULT_POOL_ACQUIRE_TIMEOUT_MS,
) {
  if (!pool || typeof pool.connect !== 'function') {
    throw new TypeError('A PostgreSQL pool is required.')
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0) {
    throw new TypeError('Pool acquire timeout must be a non-negative integer.')
  }

  let timedOut = false
  let timer
  const connectPromise = Promise.resolve()
    .then(() => pool.connect())
    .then((client) => {
      if (timedOut) client.release(true)
      return client
    })

  try {
    return await Promise.race([
      connectPromise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          reject(new PostgresPoolAcquireTimeoutError(timeoutMs))
        }, timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
    // Keep observing a late resolution or rejection after timeout.
    connectPromise.catch(() => {})
  }
}

export async function queryPostgres(pool, text, values) {
  // This fallback keeps lightweight query-only test doubles usable. A real
  // pg.Pool always has connect(), so production queries use the bounded path.
  if (typeof pool.connect !== 'function') return pool.query(text, values)
  const client = await acquirePostgresClient(pool)
  try {
    return await client.query(text, values)
  } finally {
    client.release()
  }
}

export function createPostgresPool(
  environment = process.env,
  PoolClass = Pool,
  poolOptions = {},
) {
  const pool = new PoolClass({
    ...DEFAULT_POOL_OPTIONS,
    connectionString: getDatabaseUrl(environment),
    ...poolOptions,
  })

  // Never log the connection error object: it may contain connection details.
  pool.on?.('error', () => {})
  return pool
}

export { DEFAULT_POOL_ACQUIRE_TIMEOUT_MS, DEFAULT_POOL_OPTIONS }
