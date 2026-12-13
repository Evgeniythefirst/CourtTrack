import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AuthInputError,
  AuthStorageError,
  createPostgresAuthStorage,
  hashPassword,
  hashSessionSecret,
  verifyHashedSecret,
  verifyPassword,
} from './authStorage.js'

const userId = '11111111-1111-4111-8111-111111111111'

test('scrypt password hashes are salted and verify only the original password', async () => {
  const firstHash = await hashPassword('correct horse battery staple')
  const secondHash = await hashPassword('correct horse battery staple')

  assert.notEqual(firstHash, secondHash)
  assert.equal(await verifyPassword('correct horse battery staple', firstHash), true)
  assert.equal(await verifyPassword('wrong password', firstHash), false)
  assert.equal(await verifyPassword('correct horse battery staple', 'not-a-hash'), false)
})

test('password verification rejects malformed or excessively costly scrypt parameters', async () => {
  const hash = await hashPassword('correct horse battery staple')
  const parts = hash.split('$')
  const variants = [
    ['not-a-number', parts[2], parts[3], parts[4], parts[5]],
    ['12345', parts[2], parts[3], parts[4], parts[5]],
    ['8192', parts[2], parts[3], parts[4], parts[5]],
    [parts[1], '9', parts[3], parts[4], parts[5]],
    [parts[1], parts[2], '2', parts[4], parts[5]],
    [parts[1], parts[2], parts[3], parts[4], Buffer.alloc(33).toString('base64url')],
    [parts[1], parts[2], parts[3], Buffer.alloc(15).toString('base64url'), parts[5]],
    [parts[1], parts[2], parts[3], parts[4], `${parts[5]}!`],
  ]

  for (const variant of variants) {
    assert.equal(
      await verifyPassword('correct horse battery staple', ['scrypt', ...variant].join('$')),
      false,
      variant.join('$'),
    )
  }
})

test('session secrets are stored as SHA-256 hashes and compare safely', () => {
  const sessionId = 'session-secret-value'
  const hash = hashSessionSecret(sessionId)

  assert.notEqual(hash, sessionId)
  assert.match(hash, /^[0-9a-f]{64}$/u)
  assert.equal(verifyHashedSecret(sessionId, hash), true)
  assert.equal(verifyHashedSecret('other-session', hash), false)
})

test('user registration normalizes email and never returns the password hash', async () => {
  let query
  const storage = createPostgresAuthStorage({
    query: async (text, values) => {
      query = { text, values }
      return { rows: [{ id: userId, email: values[0], created_at: '2026-01-01T00:00:00.000Z' }] }
    },
  })

  const user = await storage.createUser(' User@Example.COM ', 'correct horse battery staple')

  assert.deepEqual(user, {
    id: userId,
    email: 'user@example.com',
    createdAt: '2026-01-01T00:00:00.000Z',
  })
  assert.equal(query.values[0], 'user@example.com')
  assert.match(query.values[1], /^scrypt\$/u)
  assert.doesNotMatch(JSON.stringify(user), /battery/u)
})

test('user registration classifies invalid input separately from storage failures', async () => {
  const storage = createPostgresAuthStorage({
    query: async () => { throw new Error('query should not be reached') },
  })

  await assert.rejects(
    storage.createUser('not-an-email', 'correct horse battery staple'),
    (error) => error instanceof AuthInputError && error.code === 'INVALID_INPUT',
  )
  await assert.rejects(
    storage.createUser('user@example.com', 'short'),
    (error) => error instanceof AuthInputError && error.code === 'INVALID_INPUT',
  )
})

test('duplicate registration becomes a controlled storage error', async () => {
  const storage = createPostgresAuthStorage({
    query: async () => { throw Object.assign(new Error('duplicate'), { code: '23505' }) },
  })

  await assert.rejects(
    storage.createUser('user@example.com', 'correct horse battery staple'),
    (error) => error instanceof AuthStorageError && error.code === 'EMAIL_ALREADY_EXISTS',
  )
})

test('database failures preserve only a safe PostgreSQL diagnostic code', async () => {
  const storage = createPostgresAuthStorage({
    query: async () => {
      throw Object.assign(new Error('connection string contains a secret'), {
        code: '42P01',
      })
    },
  })

  await assert.rejects(
    storage.findUserByEmail('user@example.com'),
    (error) => error instanceof AuthStorageError
      && error.code === 'USER_LOOKUP_FAILED'
      && error.postgresCode === '42P01'
      && !('message' in error && error.message.includes('secret')),
  )
})

test('empty INSERT RETURNING result becomes a controlled storage error', async () => {
  const storage = createPostgresAuthStorage({
    query: async () => ({ rows: [] }),
  })

  await assert.rejects(
    storage.createUser('user@example.com', 'correct horse battery staple'),
    (error) => error instanceof AuthStorageError && error.code === 'USER_CREATE_FAILED',
  )
})

test('user lookup returns authentication data by normalized email', async () => {
  let values
  const storage = createPostgresAuthStorage({
    query: async (_text, queryValues) => {
      values = queryValues
      return { rows: [{ id: userId, email: 'user@example.com', password_hash: 'scrypt$hash', created_at: 'now' }] }
    },
  })

  const user = await storage.findUserByEmail(' USER@EXAMPLE.COM ')

  assert.deepEqual(values, ['user@example.com'])
  assert.equal(user.id, userId)
  assert.equal(user.passwordHash, 'scrypt$hash')
})

test('session creation stores only session and CSRF hashes', async () => {
  let values
  const now = new Date('2026-01-01T00:00:00.000Z')
  const storage = createPostgresAuthStorage({
    query: async (_text, queryValues) => {
      values = queryValues
      return { rows: [] }
    },
  }, { now: () => now, sessionTtlSeconds: 3600 })

  const session = await storage.createSession(userId)

  assert.equal(typeof session.sessionId, 'string')
  assert.equal(typeof session.csrfToken, 'string')
  assert.notEqual(values[0], session.sessionId)
  assert.equal(values[0], hashSessionSecret(session.sessionId))
  assert.equal(values[1], userId)
  assert.equal(values[3], hashSessionSecret(session.csrfToken))
  assert.equal(values[3].includes(session.csrfToken), false)
  assert.equal(session.expiresAt.toISOString(), '2026-01-01T01:00:00.000Z')
})

test('session lookup returns the user and CSRF hash without returning the session secret', async () => {
  const sessionId = 'session-secret-value'
  let values
  const storage = createPostgresAuthStorage({
    query: async (_text, queryValues) => {
      values = queryValues
      return {
        rows: [{
          user_id: userId,
          email: 'user@example.com',
          expires_at: '2026-01-01T01:00:00.000Z',
          csrf_token_hash: hashSessionSecret('csrf-secret'),
        }],
      }
    },
  }, { now: () => new Date('2026-01-01T00:00:00.000Z') })

  const session = await storage.findSession(sessionId)

  assert.deepEqual(values, [hashSessionSecret(sessionId)])
  assert.equal(session.userId, userId)
  assert.equal(session.email, 'user@example.com')
  assert.equal('sessionId' in session, false)
  assert.equal(storage.verifyCsrfToken(session, 'csrf-secret'), true)
  assert.equal(storage.verifyCsrfToken(session, 'wrong-csrf'), false)
})

test('expired session is deleted and not returned', async () => {
  const calls = []
  const storage = createPostgresAuthStorage({
    query: async (text, values) => {
      calls.push({ text, values })
      if (text.startsWith('SELECT')) {
        return { rows: [{ user_id: userId, email: 'user@example.com', expires_at: '2025-12-31T23:59:59.000Z', csrf_token_hash: 'hash' }] }
      }
      return { rowCount: 1, rows: [] }
    },
  }, { now: () => new Date('2026-01-01T00:00:00.000Z') })

  assert.equal(await storage.findSession('expired-session'), null)
  assert.equal(calls.some(({ text }) => text.startsWith('DELETE FROM sessions')), true)
})

test('session deletion uses the hash and reports whether a row was deleted', async () => {
  let values
  const storage = createPostgresAuthStorage({
    query: async (_text, queryValues) => {
      values = queryValues
      return { rowCount: 1, rows: [] }
    },
  })

  assert.equal(await storage.deleteSession('session-secret-value'), true)
  assert.deepEqual(values, [hashSessionSecret('session-secret-value')])
})
