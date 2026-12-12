import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveStorageMode } from './storageConfig.js'

test('production requires DATABASE_URL', () => {
  for (const DATABASE_URL of [undefined, '', '   ']) {
    assert.throws(
      () => resolveStorageMode({ NODE_ENV: 'production', DATABASE_URL }),
      /DATABASE_URL is required in production/,
    )
  }
})

test('production rejects malformed and unsupported database URLs', () => {
  for (const DATABASE_URL of ['not a url', 'http://localhost/db', 'postgres:///db']) {
    assert.throws(
      () => resolveStorageMode({ NODE_ENV: 'production', DATABASE_URL }),
      /valid PostgreSQL URL/,
    )
  }
})

test('production always selects PostgreSQL regardless of JSON storage settings', () => {
  for (const COURTTRACK_STORAGE of ['local', 'yandex']) {
    assert.equal(
      resolveStorageMode({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://localhost/courttrack',
        COURTTRACK_STORAGE,
      }),
      'postgres',
    )
  }
})

test('production accepts both PostgreSQL URL schemes', () => {
  assert.equal(
    resolveStorageMode({ NODE_ENV: 'production', DATABASE_URL: 'postgres://localhost/courttrack' }),
    'postgres',
  )
  assert.equal(
    resolveStorageMode({ NODE_ENV: 'production', DATABASE_URL: 'postgresql://localhost/courttrack' }),
    'postgres',
  )
})

test('development preserves local and Yandex storage without DATABASE_URL', () => {
  assert.equal(resolveStorageMode({ NODE_ENV: 'development' }), 'local')
  assert.equal(resolveStorageMode({ NODE_ENV: 'development', COURTTRACK_STORAGE: 'local' }), 'local')
  assert.equal(resolveStorageMode({ NODE_ENV: 'development', COURTTRACK_STORAGE: 'yandex' }), 'yandex')
})

test('a configured database URL never falls back to JSON storage', () => {
  assert.equal(
    resolveStorageMode({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://localhost/courttrack',
      COURTTRACK_STORAGE: 'local',
    }),
    'postgres',
  )
})
