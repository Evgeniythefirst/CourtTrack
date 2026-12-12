import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPostgresPool, getDatabaseUrl, getSafePostgresErrorDetails } from './postgres.js'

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
