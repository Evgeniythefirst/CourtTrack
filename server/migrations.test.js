import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runMigrations } from './migrations.js'

const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url))

test('migration runner applies pending migrations under an advisory lock', async () => {
  const calls = []
  const client = {
    async query(text, values) {
      calls.push({ text, values })
      if (text.includes('SELECT version FROM schema_migrations')) return { rows: [] }
      return { rows: [] }
    },
    release() {
      calls.push({ text: 'release' })
    },
  }
  const pool = { connect: async () => client }

  const result = await runMigrations({ pool, migrationsDir })

  assert.deepEqual(result.applied, ['001_initial', '002_session_csrf'])
  assert.equal(calls[0].text, 'SELECT pg_advisory_lock(hashtext($1))')
  assert.ok(calls.some(({ text }) => text.includes('CREATE TABLE IF NOT EXISTS schema_migrations')))
  assert.ok(calls.some(({ text }) => text.includes('CREATE TABLE IF NOT EXISTS users')))
  assert.ok(calls.some(({ text }) => text.includes('ADD COLUMN IF NOT EXISTS csrf_token_hash')))
  assert.ok(calls.some(({ text }) => text === 'COMMIT'))
  assert.equal(calls.at(-2).text, 'SELECT pg_advisory_unlock(hashtext($1))')
  assert.equal(calls.at(-1).text, 'release')
})

test('migration runner rolls back a failed migration and releases the client', async () => {
  const calls = []
  const client = {
    async query(text) {
      calls.push(text)
      if (text.includes('SELECT version FROM schema_migrations')) return { rows: [] }
      if (text.includes('CREATE TABLE IF NOT EXISTS users')) throw new Error('migration failed')
      return { rows: [] }
    },
    release() {
      calls.push('release')
    },
  }

  await assert.rejects(
    runMigrations({ pool: { connect: async () => client }, migrationsDir }),
    /migration failed/,
  )
  assert.ok(calls.includes('ROLLBACK'))
  assert.equal(calls.at(-1), 'release')
})
