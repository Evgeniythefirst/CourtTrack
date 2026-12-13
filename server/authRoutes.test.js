import assert from 'node:assert/strict'
import { once } from 'node:events'
import { afterEach, test } from 'node:test'
import { createAppServer } from './app.js'
import { AuthStorageError, createPostgresAuthStorage } from './authStorage.js'

const servers = new Set()

function createAuthFixture() {
  const users = new Map()
  const sessions = new Map()
  let nextUserId = 1

  return {
    users,
    sessions,
    authStorage: {
      async createUser(email, password) {
        const normalizedEmail = email.trim().toLowerCase()
        if (users.has(normalizedEmail)) throw Object.assign(new Error(), { code: 'EMAIL_ALREADY_EXISTS' })
        const user = { id: `${String(nextUserId++).padStart(8, '0')}-1111-4111-8111-111111111111`, email: normalizedEmail, passwordHash: password }
        users.set(normalizedEmail, user)
        return { id: user.id, email: user.email }
      },
      async findUserByEmail(email) {
        return users.get(email.trim().toLowerCase()) ?? null
      },
      async verifyPassword(password, passwordHash) {
        return password === passwordHash
      },
      async createSession(userId) {
        const sessionId = `session-${userId}`
        const csrfToken = `csrf-${userId}`
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
        sessions.set(sessionId, { userId, email: [...users.values()].find((user) => user.id === userId).email, csrfToken, expiresAt })
        return { sessionId, csrfToken, expiresAt }
      },
      async findSession(sessionId) {
        const session = sessions.get(sessionId)
        if (!session || session.expiresAt <= new Date()) {
          sessions.delete(sessionId)
          return null
        }
        return { ...session, csrfTokenHash: session.csrfToken }
      },
      async deleteSession(sessionId) {
        return sessions.delete(sessionId)
      },
      verifyCsrfToken(session, token) {
        return session?.csrfTokenHash === token
      },
    },
  }
}

async function startServer(options) {
  const server = createAppServer({ logger: { error() {} }, ...options })
  servers.add(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}

function cookieFrom(response) {
  return response.headers.get('set-cookie').split(';', 1)[0]
}

async function jsonRequest(url, path, options = {}) {
  const response = await fetch(`${url}${path}`, {
    headers: { 'Content-Type': 'application/json', ...options.headers },
    ...options,
  })
  return { response, body: await response.json() }
}

afterEach(async () => {
  await Promise.all([...servers].map((server) => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })))
  servers.clear()
})

test('registers users, rejects duplicate email and hides login failure details', async () => {
  const fixture = createAuthFixture()
  const baseUrl = await startServer({ authStorage: fixture.authStorage, store: null })
  const first = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'User@example.com', password: 'correct horse battery staple' }),
  })
  assert.equal(first.response.status, 201)
  assert.deepEqual(first.body.user, { email: 'user@example.com' })
  assert.equal(first.body.user.password, undefined)

  const duplicate = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'user@example.com', password: 'another password' }),
  })
  assert.equal(duplicate.response.status, 409)

  const wrong = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'user@example.com', password: 'wrong password' }),
  })
  const unknown = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'missing@example.com', password: 'wrong password' }),
  })
  assert.equal(wrong.response.status, 401)
  assert.equal(unknown.response.status, 401)
  assert.deepEqual(wrong.body, unknown.body)
})

test('registration rejects invalid user data with 400 instead of 503', async () => {
  let queryCalls = 0
  const authStorage = createPostgresAuthStorage({
    query: async () => {
      queryCalls += 1
      throw new Error('query should not be reached for invalid input')
    },
  })
  const baseUrl = await startServer({ authStorage, store: null })

  const invalidEmail = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'not-an-email', password: 'correct horse battery staple' }),
  })
  const invalidPassword = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'user@example.com', password: 'short' }),
  })
  const missingPassword = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'user@example.com' }),
  })

  assert.equal(invalidEmail.response.status, 400)
  assert.equal(invalidPassword.response.status, 400)
  assert.equal(missingPassword.response.status, 400)
  assert.equal(queryCalls, 0)
})

test('registration storage failures remain 503 and are not treated as input errors', async () => {
  const fixture = createAuthFixture()
  fixture.authStorage.createUser = async () => {
    throw Object.assign(new Error('database unavailable'), { code: 'ECONNREFUSED' })
  }
  const baseUrl = await startServer({ authStorage: fixture.authStorage, store: null })

  const result = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'user@example.com', password: 'correct horse battery staple' }),
  })

  assert.equal(result.response.status, 503)
})

test('unexpected registration failures return 500', async () => {
  const fixture = createAuthFixture()
  fixture.authStorage.createUser = async () => {
    throw Object.assign(new Error('unexpected implementation failure'), { code: 'ABCDE' })
  }
  const baseUrl = await startServer({ authStorage: fixture.authStorage, store: null })

  const result = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'user@example.com', password: 'correct horse battery staple' }),
  })

  assert.equal(result.response.status, 500)
})

test('logout invalidates the session and expired sessions are rejected', async () => {
  const fixture = createAuthFixture()
  const baseUrl = await startServer({ authStorage: fixture.authStorage, store: null })
  const registered = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'user@example.com', password: 'correct horse battery staple' }),
  })
  const cookie = cookieFrom(registered.response)
  const me = await jsonRequest(baseUrl, '/api/auth/me', { headers: { Cookie: cookie } })
  assert.equal(me.response.status, 200)

  const logout = await jsonRequest(baseUrl, '/api/auth/logout', {
    method: 'POST',
    headers: { Cookie: cookie, Origin: baseUrl, 'X-CSRF-Token': registered.body.csrfToken },
    body: '{}',
  })
  assert.equal(logout.response.status, 200)
  const afterLogout = await jsonRequest(baseUrl, '/api/auth/me', { headers: { Cookie: cookie } })
  assert.equal(afterLogout.response.status, 401)

  const login = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'user@example.com', password: 'correct horse battery staple' }),
  })
  const newSession = fixture.sessions.get(cookieFrom(login.response).split('=')[1])
  newSession.expiresAt = new Date(Date.now() - 1)
  const expired = await jsonRequest(baseUrl, '/api/auth/me', { headers: { Cookie: cookieFrom(login.response) } })
  assert.equal(expired.response.status, 401)
})

test('guests receive 401 and users can access only their own lists', async () => {
  const fixture = createAuthFixture()
  const lists = new Map()
  const store = {
    readTrackedCaseIds: async (userId) => lists.get(userId) ?? [],
    writeTrackedCaseIds: async (userId, ids) => { lists.set(userId, ids); return ids },
    readSavedStudentDocumentIds: async () => [],
    writeSavedStudentDocumentIds: async () => [],
  }
  const baseUrl = await startServer({ authStorage: fixture.authStorage, store })
  const guest = await fetch(`${baseUrl}/api/tracked-cases`)
  assert.equal(guest.status, 401)

  const register = async (email) => jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email, password: 'correct horse battery staple' }),
  })
  const userA = await register('a@example.com')
  const userB = await register('b@example.com')
  const cookieA = cookieFrom(userA.response)
  const cookieB = cookieFrom(userB.response)
  const putA = await jsonRequest(baseUrl, '/api/tracked-cases', {
    method: 'PUT',
    headers: { Cookie: cookieA, Origin: baseUrl, 'X-CSRF-Token': userA.body.csrfToken },
    body: JSON.stringify({ trackedCaseIds: ['А40-11834/2026'] }),
  })
  assert.equal(putA.response.status, 200)
  const readA = await jsonRequest(baseUrl, '/api/tracked-cases', { headers: { Cookie: cookieA } })
  const readB = await jsonRequest(baseUrl, '/api/tracked-cases', { headers: { Cookie: cookieB } })
  assert.deepEqual(readA.body.trackedCaseIds, ['А40-11834/2026'])
  assert.deepEqual(readB.body.trackedCaseIds, [])
  assert.equal([...lists.keys()].length, 1)
})

test('CSRF and Origin checks protect mutations, and login rate limiting is enforced', async () => {
  const fixture = createAuthFixture()
  const limiter = { calls: 0, allow() { this.calls += 1; return this.calls <= 1 } }
  let writeCalled = false
  const baseUrl = await startServer({
    authStorage: fixture.authStorage,
    store: {
      readTrackedCaseIds: async () => [],
      writeTrackedCaseIds: async () => { writeCalled = true },
    },
    rateLimiter: limiter,
  })
  const first = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'user@example.com', password: 'correct horse battery staple' }),
  })
  assert.equal(first.response.status, 201)
  const limited = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'user@example.com', password: 'correct horse battery staple' }),
  })
  assert.equal(limited.response.status, 429)

  const csrf = await fetch(`${baseUrl}/api/tracked-cases`, {
    method: 'PUT',
    headers: { Cookie: cookieFrom(first.response), Origin: baseUrl, 'Content-Type': 'application/json' },
    body: JSON.stringify({ trackedCaseIds: [] }),
  })
  assert.equal(csrf.status, 403)
  assert.equal(writeCalled, false)

  const origin = await fetch(`${baseUrl}/api/tracked-cases`, {
    method: 'PUT',
    headers: {
      Cookie: cookieFrom(first.response),
      Origin: 'https://attacker.example',
      'X-CSRF-Token': first.body.csrfToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ trackedCaseIds: [] }),
  })
  assert.equal(origin.status, 403)
  assert.equal(writeCalled, false)
})

test('auth rate limits ignore spoofed IP headers and keep email keys private', async () => {
  const fixture = createAuthFixture()
  const keys = []
  const baseUrl = await startServer({
    authStorage: fixture.authStorage,
    store: null,
    rateLimitSecret: 'test-rate-limit-secret-that-is-not-an-email',
    rateLimiter: {
      allow(key, options) {
        keys.push({ key, options })
        return true
      },
    },
  })

  for (const email of [' User@example.com ', 'user@example.com', 'other@example.com']) {
    await jsonRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        'X-Forwarded-For': '203.0.113.10',
        'CF-Connecting-IP': '198.51.100.20',
      },
      body: JSON.stringify({ email, password: 'wrong password' }),
    })
  }

  const emailKeys = keys.filter(({ key }) => key.startsWith('/login:email:'))
  assert.equal(emailKeys.length, 3)
  assert.equal(emailKeys[0].key, emailKeys[1].key)
  assert.notEqual(emailKeys[0].key, emailKeys[2].key)
  assert.equal(keys.every(({ key }) => !key.includes('203.0.113.10') && !key.includes('198.51.100.20')), true)
  assert.equal(keys.every(({ key }) => !key.includes('user@example.com') && !key.includes('other@example.com')), true)
  assert.match(keys[0].key, /\/login:socket:127\.0\.0\.1/u)
  assert.equal(emailKeys.every(({ options }) => options === undefined), true)
})

test('login email limiting is independent and registration has no email bucket', async () => {
  const fixture = createAuthFixture()
  const counts = new Map()
  const baseUrl = await startServer({
    authStorage: fixture.authStorage,
    store: null,
    rateLimitSecret: 'test-rate-limit-secret-that-is-not-an-email',
    rateLimiter: {
      allow(key, options = {}) {
        const count = (counts.get(key) ?? 0) + 1
        counts.set(key, count)
        return count <= (options.maxAttempts ?? 10)
      },
    },
  })

  const login = async (email) => jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email, password: 'wrong password' }),
  })

  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal((await login('user@example.com')).response.status, 401)
  }
  assert.equal((await login('user@example.com')).response.status, 429)
  assert.equal((await login('other@example.com')).response.status, 401)

  const registration = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'user@example.com', password: 'correct horse battery staple' }),
  })
  assert.equal(registration.response.status, 201)
})

test('registration and login reject missing or incorrect Origin before credentials are processed', async () => {
  const fixture = createAuthFixture()
  let createUserCalls = 0
  const originalCreateUser = fixture.authStorage.createUser
  fixture.authStorage.createUser = async (...args) => {
    createUserCalls += 1
    return originalCreateUser(...args)
  }
  const baseUrl = await startServer({ authStorage: fixture.authStorage, store: null })

  const missingOrigin = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'user@example.com', password: 'correct horse battery staple' }),
  })
  const wrongOrigin = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: 'https://attacker.example' },
    body: JSON.stringify({ email: 'user@example.com', password: 'correct horse battery staple' }),
  })
  const missingLoginOrigin = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'user@example.com', password: 'correct horse battery staple' }),
  })

  assert.equal(missingOrigin.response.status, 403)
  assert.equal(wrongOrigin.response.status, 403)
  assert.equal(missingLoginOrigin.response.status, 403)
  assert.equal(createUserCalls, 0)
})

test('login accepts the correct Origin and CSRF-cookie Secure follows the environment', async () => {
  const fixture = createAuthFixture()
  const localUrl = await startServer({ authStorage: fixture.authStorage, store: null })
  const localOrigin = localUrl
  const localRegistration = await jsonRequest(localUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: localOrigin },
    body: JSON.stringify({ email: 'local@example.com', password: 'correct horse battery staple' }),
  })
  assert.equal(localRegistration.response.status, 201)
  assert.doesNotMatch(localRegistration.response.headers.get('set-cookie'), /courttrack-csrf=[^;]+;[^\r\n]*Secure/u)

  const productionFixture = createAuthFixture()
  const productionUrl = await startServer({ authStorage: productionFixture.authStorage, store: null, isProduction: true })
  const productionOrigin = `https://${new URL(productionUrl).host}`
  const productionRegistration = await jsonRequest(productionUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: productionOrigin },
    body: JSON.stringify({ email: 'production@example.com', password: 'correct horse battery staple' }),
  })
  assert.equal(productionRegistration.response.status, 201)
  assert.match(productionRegistration.response.headers.get('set-cookie'), /courttrack-csrf=[^;]+;[^\r\n]*Secure/u)

  const login = await jsonRequest(localUrl, '/api/auth/login', {
    method: 'POST',
    headers: { Origin: localOrigin },
    body: JSON.stringify({ email: 'local@example.com', password: 'correct horse battery staple' }),
  })
  assert.equal(login.response.status, 200)
})

test('authentication failures log safe operation metadata without database details', async () => {
  const logged = []
  const fixture = createAuthFixture()
  fixture.authStorage.createUser = async () => {
    throw new AuthStorageError(
      'USER_CREATE_FAILED',
      'Unable to create the account.',
      '42P01',
    )
  }
  const baseUrl = await startServer({
    authStorage: fixture.authStorage,
    store: null,
    logger: { error: (...args) => logged.push(args) },
  })

  const result = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    headers: { Origin: baseUrl },
    body: JSON.stringify({ email: 'user@example.com', password: 'correct horse battery staple' }),
  })

  assert.equal(result.response.status, 503)
  assert.equal(logged[0][1].operation, '/register')
  assert.equal(logged[0][1].stage, 'createUser')
  assert.equal(logged[0][1].name, 'AuthStorageError')
  assert.equal(logged[0][1].code, 'USER_CREATE_FAILED')
  assert.equal(logged[0][1].postgresCode, '42P01')
  assert.match(logged[0][1].source, /authRoutes\.test\.js:\d+:\d+/u)
  assert.equal(JSON.stringify(logged).includes('secret'), false)
})

test('public search remains available to guests and database failure does not use JSON storage', async () => {
  const baseUrl = await startServer({
    authStorage: { findSession: async () => { throw new Error('database unavailable') } },
    store: { readTrackedCaseIds: async () => { throw new Error('must not use fallback') } },
    dataNewton: { search: async () => [] },
  })
  const search = await fetch(`${baseUrl}/api/cases/search?q=7707083893`)
  assert.equal(search.status, 200)
  const protectedResponse = await fetch(`${baseUrl}/api/tracked-cases`, {
    headers: { Cookie: 'courttrack-session=known-session' },
  })
  assert.equal(protectedResponse.status, 503)
})
