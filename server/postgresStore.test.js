import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPostgresStore } from './postgresStore.js'

const userId = '11111111-1111-4111-8111-111111111111'
const otherUserId = '22222222-2222-4222-8222-222222222222'

test('PostgreSQL storage reads tracked cases for the supplied user only', async () => {
  let received
  const pool = {
    async query() {
      throw new Error('pool.query should not be used directly')
    },
    connect: async () => ({
      async query(text, values) {
        received = { text, values }
        return { rows: [{ case_id: 'А40-11834/2026' }] }
      },
      release() {},
    }),
  }

  const store = createPostgresStore(pool)
  assert.deepEqual(await store.readTrackedCaseIds(userId), ['А40-11834/2026'])
  assert.deepEqual(received.values, [userId])
  assert.match(received.text, /FROM tracked_cases/)
})

test('PostgreSQL storage replaces only the supplied user list in a transaction', async () => {
  const calls = []
  const client = {
    async query(text, values) {
      calls.push({ text, values })
    },
    release() {
      calls.push({ text: 'RELEASE' })
    },
  }
  const store = createPostgresStore({
    query: async () => ({ rows: [] }),
    connect: async () => client,
  })

  const result = await store.writeTrackedCaseIds(userId, ['А40-11834/2026'])

  assert.deepEqual(result, ['А40-11834/2026'])
  assert.equal(calls[0].text, 'BEGIN')
  assert.deepEqual(calls[1].values, [userId])
  assert.deepEqual(calls[2].values, [userId, 'А40-11834/2026'])
  assert.equal(calls.at(-2).text, 'COMMIT')
  assert.equal(calls.at(-1).text, 'RELEASE')
})

test('two users read and write separate tracked-case lists', async () => {
  const rowsByUser = new Map([
    [userId, ['А40-11834/2026']],
    [otherUserId, ['А56-39482/2026']],
  ])
  const pool = {
    async query(text, values) {
      if (text.startsWith('SELECT')) {
        return { rows: (rowsByUser.get(values[0]) ?? []).map((caseId) => ({ case_id: caseId })) }
      }
      throw new Error(`Unexpected query: ${text}`)
    },
    connect: async () => ({
      async query(text, values) {
        if (text.startsWith('SELECT')) {
          return { rows: (rowsByUser.get(values[0]) ?? []).map((caseId) => ({ case_id: caseId })) }
        }
        if (text.startsWith('DELETE')) rowsByUser.set(values[0], [])
        if (text.startsWith('INSERT')) rowsByUser.get(values[0]).push(values[1])
      },
      release() {},
    }),
  }
  const store = createPostgresStore(pool)

  await store.writeTrackedCaseIds(userId, ['А40-1000/2024'])

  assert.deepEqual(await store.readTrackedCaseIds(userId), ['А40-1000/2024'])
  assert.deepEqual(await store.readTrackedCaseIds(otherUserId), ['А56-39482/2026'])
})

test('two users keep saved student materials isolated', async () => {
  const documentId = 'vsrf-review-2-2026'
  const savedByUser = new Map([
    [userId, []],
    [otherUserId, []],
  ])
  const pool = {
    async query(text, values) {
      if (text.startsWith('SELECT')) {
        return {
          rows: (savedByUser.get(values[0]) ?? [])
            .map((savedDocumentId) => ({ document_id: savedDocumentId })),
        }
      }
      throw new Error(`Unexpected query: ${text}`)
    },
    connect: async () => ({
      async query(text, values) {
        if (text.startsWith('SELECT')) {
          return {
            rows: (savedByUser.get(values[0]) ?? [])
              .map((savedDocumentId) => ({ document_id: savedDocumentId })),
          }
        }
        if (text.startsWith('DELETE')) savedByUser.set(values[0], [])
        if (text.startsWith('INSERT')) savedByUser.get(values[0]).push(values[1])
      },
      release() {},
    }),
  }
  const store = createPostgresStore(pool)

  await store.writeSavedStudentDocumentIds(userId, [documentId])

  assert.deepEqual(await store.readSavedStudentDocumentIds(userId), [documentId])
  assert.deepEqual(await store.readSavedStudentDocumentIds(otherUserId), [])

  await store.writeSavedStudentDocumentIds(otherUserId, [documentId])

  assert.deepEqual(await store.readSavedStudentDocumentIds(userId), [documentId])
  assert.deepEqual(await store.readSavedStudentDocumentIds(otherUserId), [documentId])

  await store.writeSavedStudentDocumentIds(otherUserId, [])

  assert.deepEqual(await store.readSavedStudentDocumentIds(userId), [documentId])
  assert.deepEqual(await store.readSavedStudentDocumentIds(otherUserId), [])
})

test('writing user A does not delete or change user B records', async () => {
  const calls = []
  const client = {
    async query(text, values) {
      calls.push({ text, values })
    },
    release() {},
  }
  const store = createPostgresStore({
    query: async () => ({ rows: [] }),
    connect: async () => client,
  })

  await store.writeTrackedCaseIds(userId, ['А40-1000/2024'])

  const deleteCall = calls.find(({ text }) => text.startsWith('DELETE'))
  const insertCall = calls.find(({ text }) => text.startsWith('INSERT'))
  assert.deepEqual(deleteCall.values, [userId])
  assert.deepEqual(insertCall.values, [userId, 'А40-1000/2024'])
  assert.ok(calls.every(({ values }) => !values || !values.includes(otherUserId)))
})

test('INSERT failure rolls back the transaction and releases the connection', async () => {
  const calls = []
  const client = {
    async query(text) {
      calls.push(text)
      if (text.startsWith('INSERT')) throw new Error('insert failed')
    },
    release() {
      calls.push('RELEASE')
    },
  }
  const store = createPostgresStore({
    query: async () => ({ rows: [] }),
    connect: async () => client,
  })

  await assert.rejects(
    store.writeTrackedCaseIds(userId, ['А40-1000/2024']),
    /insert failed/,
  )
  assert.ok(calls.includes('ROLLBACK'))
  assert.equal(calls.at(-1), 'RELEASE')
})

test('PostgreSQL storage requires a UUID userId and validates document IDs', async () => {
  const store = createPostgresStore({
    query: async () => ({ rows: [] }),
    connect: async () => { throw new Error('connect should not be used') },
  })

  await assert.rejects(store.readTrackedCaseIds('email@example.com'), /valid UUID userId/)
  await assert.rejects(
    store.writeSavedStudentDocumentIds(userId, ['../../not-a-document']),
    /invalid/i,
  )
})
