import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyPostgresConnection } from './postgresHealth.js'

test('PostgreSQL connection check runs a harmless query', async () => {
  const queries = []
  await verifyPostgresConnection({
    async query(sql) {
      queries.push(sql)
    },
  })
  assert.deepEqual(queries, ['SELECT 1'])
})

test('PostgreSQL connection failure becomes a safe startup error', async () => {
  await assert.rejects(
    verifyPostgresConnection({
      async query() {
        throw Object.assign(new Error('postgresql://user:secret@example/db'), { code: 'ECONNREFUSED' })
      },
    }),
    (error) => {
      assert.equal(error.message, 'CourtTrack PostgreSQL connection check failed.')
      assert.equal(error.message.includes('secret'), false)
      return true
    },
  )
})
