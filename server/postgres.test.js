import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  acquirePostgresClient,
  createPostgresPool,
  getDatabaseUrl,
  getSafePostgresErrorDetails,
  PostgresPoolAcquireTimeoutError,
} from './postgres.js'

test('database URL is read from the supplied environment without logging it', () => {
  assert.equal(getDatabaseUrl({ DATABASE_URL: 'postgresql://test:secret@localhost/db' }), 'postgresql://test:secret@localhost/db')
  assert.throws(() => getDatabaseUrl({}), /DATABASE_URL is required/)
})

test('database URL validation accepts PostgreSQL schemes and rejects other values', () => {
  assert.equal(getDatabaseUrl({ DATABASE_URL: 'postgres://localhost/db' }), 'postgres://localhost/db')
  assert.equal(getDatabaseUrl({ DATABASE_URL: 'postgresql://localhost/db' }), 'postgresql://localhost/db')

  for (const DATABASE_URL of ['', '   ', 'not a url', 'http://localhost/db', 'postgres:///db']) {
    assert.throws(
      () => getDatabaseUrl({ DATABASE_URL }),
      /DATABASE_URL (?:is required|must be a valid PostgreSQL URL)/,
    )
  }
})

test('PostgreSQL pool receives connection settings without connecting during construction', () => {
  let receivedConfig
  class FakePool {
    constructor(config) {
      receivedConfig = config
    }

    on() {}
  }

  createPostgresPool({ DATABASE_URL: 'postgresql://test:secret@localhost/db' }, FakePool)
  assert.deepEqual(receivedConfig, {
    connectionString: 'postgresql://test:secret@localhost/db',
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  })
})

test('PostgreSQL diagnostics expose only safe error metadata', () => {
  assert.deepEqual(
    getSafePostgresErrorDetails(Object.assign(new Error('postgresql://user:secret@example/db'), {
      code: '42P01',
    })),
    { name: 'Error', code: '42P01', postgresCode: '42P01' },
  )
})

test('runtime pool options can override only the runtime pool', () => {
  let receivedConfig
  class FakePool {
    constructor(config) { receivedConfig = config }
    on() {}
  }

  createPostgresPool({ DATABASE_URL: 'postgresql://localhost/db' }, FakePool, {
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 30_000,
  })

  assert.equal(receivedConfig.statement_timeout, 15_000)
  assert.equal(receivedConfig.idle_in_transaction_session_timeout, 30_000)
  assert.equal(receivedConfig.max, 5)
  assert.equal(receivedConfig.connectionTimeoutMillis, 10_000)
  assert.equal(receivedConfig.idleTimeoutMillis, 30_000)
})

test('pool acquire timeout destroys a client that arrives late', async () => {
  let releaseMode
  const pool = {
    connect: () => new Promise((resolve) => setTimeout(() => resolve({
      release(destroy) { releaseMode = destroy },
    }), 25)),
  }

  await assert.rejects(acquirePostgresClient(pool, 5), PostgresPoolAcquireTimeoutError)
  await new Promise((resolve) => setTimeout(resolve, 35))
  assert.equal(releaseMode, true)
})

test('pool acquire timeout rejects a queued client after five seconds', async () => {
  const startedAt = Date.now()
  await assert.rejects(
    acquirePostgresClient({ connect: () => new Promise(() => {}) }),
    PostgresPoolAcquireTimeoutError,
  )
  assert.ok(Date.now() - startedAt >= 4_900)
})

test('normal pool acquire is released exactly once', async () => {
  let releases = 0
  const client = { release() { releases += 1 } }
  const acquired = await acquirePostgresClient({ connect: async () => client })
  acquired.release()
  assert.equal(releases, 1)
})
