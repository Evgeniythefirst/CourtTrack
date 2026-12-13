import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { configureHttpTimeouts, createAppServer, createRateLimiter } from './app.js'
import { createYandexDiskStore } from './yandexDisk.js'

const servers = new Set()
const temporaryDirectories = new Set()

function createTestSession(userId = '11111111-1111-4111-8111-111111111111') {
  return {
    authStorage: {
      findSession: async (sessionId) => sessionId === 'test-session'
        ? { userId, email: `${userId}@example.com`, csrfTokenHash: 'test-csrf', expiresAt: new Date('2027-01-01') }
        : null,
      verifyCsrfToken: (session, token) => session?.csrfTokenHash === token,
    },
    headers: (mutating = false, baseUrl = 'http://127.0.0.1') => ({
      Cookie: 'courttrack-session=test-session',
      ...(mutating ? { Origin: baseUrl, 'X-CSRF-Token': 'test-csrf' } : {}),
    }),
  }
}

async function startServer(options) {
  const server = createAppServer(options)
  servers.add(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}

afterEach(async () => {
  await Promise.all([...servers].map((server) => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })))
  servers.clear()
  await Promise.all([...temporaryDirectories].map((directory) => rm(directory, { recursive: true, force: true })))
  temporaryDirectories.clear()
})

test('production server serves the frontend and falls back to index.html for app routes', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'courttrack-static-'))
  temporaryDirectories.add(staticDir)
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><div id="root"></div>')
  await writeFile(join(staticDir, 'assets.js'), 'console.log("courttrack")')

  const baseUrl = await startServer({
    store: null,
    staticDir,
    logger: { error() {} },
  })

  const rootResponse = await fetch(`${baseUrl}/`)
  assert.equal(rootResponse.status, 200)
  assert.equal(rootResponse.headers.get('content-type'), 'text/html; charset=utf-8')
  assert.match(rootResponse.headers.get('content-security-policy'), /default-src 'self'/u)
  assert.match(rootResponse.headers.get('content-security-policy'), /worker-src 'self' blob:/u)
  assert.doesNotMatch(rootResponse.headers.get('content-security-policy'), /unsafe-eval/u)
  assert.equal(rootResponse.headers.get('referrer-policy'), 'strict-origin-when-cross-origin')
  assert.match(rootResponse.headers.get('permissions-policy'), /camera=\(\)/u)
  assert.equal(rootResponse.headers.get('x-frame-options'), 'DENY')
  assert.equal(rootResponse.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(rootResponse.headers.get('strict-transport-security'), null)
  assert.match(await rootResponse.text(), /id="root"/)

  const appRouteResponse = await fetch(`${baseUrl}/cases/A40-1000-2024`)
  assert.equal(appRouteResponse.status, 200)
  assert.match(await appRouteResponse.text(), /id="root"/)

  const assetResponse = await fetch(`${baseUrl}/assets.js`)
  assert.equal(assetResponse.status, 200)
  assert.equal(assetResponse.headers.get('content-type'), 'text/javascript; charset=utf-8')

  const missingAssetResponse = await fetch(`${baseUrl}/missing.js`)
  assert.equal(missingAssetResponse.status, 404)
  assert.equal(missingAssetResponse.headers.get('x-frame-options'), 'DENY')
  assert.match(missingAssetResponse.headers.get('content-security-policy'), /frame-ancestors 'none'/u)
})

test('HTTP timeouts are configured before the server starts', () => {
  const server = configureHttpTimeouts(createAppServer({ store: null }))
  assert.equal(server.requestTimeout, 120_000)
  assert.equal(server.headersTimeout, 15_000)
  assert.equal(server.keepAliveTimeout, 5_000)
  assert.equal(server.timeout, 0)
})

test('production security headers include HSTS without broader directives', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'courttrack-static-'))
  temporaryDirectories.add(staticDir)
  await writeFile(join(staticDir, 'index.html'), '<!doctype html>frontend')

  const baseUrl = await startServer({
    store: null,
    staticDir,
    isProduction: true,
    logger: { error() {} },
  })

  const response = await fetch(`${baseUrl}/`)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
})

test('production server keeps API routes separate from frontend fallback', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'courttrack-static-'))
  temporaryDirectories.add(staticDir)
  await writeFile(join(staticDir, 'index.html'), '<!doctype html>frontend')

  const baseUrl = await startServer({
    store: null,
    staticDir,
    logger: { error() {} },
  })

  const response = await fetch(`${baseUrl}/api/unknown`)
  assert.equal(response.status, 404)
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.match(response.headers.get('content-security-policy'), /object-src 'none'/u)
  assert.deepEqual(await response.json(), { error: 'Not found.' })
})

test('GET returns the tracked IDs from the store', async () => {
  const trackedCaseIds = ['А40-11834/2026']
  const session = createTestSession()
  const baseUrl = await startServer({
    authStorage: session.authStorage,
    store: { readTrackedCaseIds: async () => trackedCaseIds },
    logger: { error() {} },
  })

  const response = await fetch(`${baseUrl}/api/tracked-cases`, { headers: session.headers() })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { trackedCaseIds })
})

test('PUT persists only validated tracked case IDs', async () => {
  let savedIds = []
  const session = createTestSession()
  const baseUrl = await startServer({
    authStorage: session.authStorage,
    store: {
      readTrackedCaseIds: async () => savedIds,
      writeTrackedCaseIds: async (_userId, ids) => { savedIds = ids },
    },
    logger: { error() {} },
  })

  const response = await fetch(`${baseUrl}/api/tracked-cases`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...session.headers(true, baseUrl) },
    body: JSON.stringify({ trackedCaseIds: ['А40-11834/2026'] }),
  })
  assert.equal(response.status, 200)
  assert.deepEqual(savedIds, ['А40-11834/2026'])
  assert.deepEqual(await response.json(), { trackedCaseIds: savedIds })

  const reloadResponse = await fetch(`${baseUrl}/api/tracked-cases`, { headers: session.headers() })
  assert.deepEqual(await reloadResponse.json(), { trackedCaseIds: savedIds })
})

test('PUT accepts valid case numbers with varying sequence lengths', async () => {
  let savedIds = []
  const session = createTestSession()
  const baseUrl = await startServer({
    authStorage: session.authStorage,
    store: {
      readTrackedCaseIds: async () => savedIds,
      writeTrackedCaseIds: async (_userId, ids) => { savedIds = ids },
    },
    logger: { error() {} },
  })

  const response = await fetch(`${baseUrl}/api/tracked-cases`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...session.headers(true, baseUrl) },
    body: JSON.stringify({ trackedCaseIds: ['А40-7/2026'] }),
  })

  assert.equal(response.status, 200)
  assert.deepEqual(savedIds, ['А40-7/2026'])
})

test('PUT rejects malformed IDs and never calls the store', async () => {
  let writeCalled = false
  const session = createTestSession()
  const baseUrl = await startServer({
    authStorage: session.authStorage,
    store: {
      readTrackedCaseIds: async () => [],
      writeTrackedCaseIds: async () => { writeCalled = true },
    },
    logger: { error() {} },
  })

  const response = await fetch(`${baseUrl}/api/tracked-cases`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...session.headers(true, baseUrl) },
    body: JSON.stringify({ trackedCaseIds: ['../../another-file'] }),
  })
  assert.equal(response.status, 400)
  assert.equal(writeCalled, false)
})

test('student-material route reads and persists validated document IDs', async () => {
  let savedStudentDocumentIds = []
  const session = createTestSession()
  const baseUrl = await startServer({
    authStorage: session.authStorage,
    store: {
      readSavedStudentDocumentIds: async () => savedStudentDocumentIds,
      writeSavedStudentDocumentIds: async (_userId, ids) => { savedStudentDocumentIds = ids },
    },
    logger: { error() {} },
  })

  const writeResponse = await fetch(`${baseUrl}/api/student-materials`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...session.headers(true, baseUrl) },
    body: JSON.stringify({ savedStudentDocumentIds: ['vsrf-review-2-2026'] }),
  })
  assert.equal(writeResponse.status, 200)
  assert.deepEqual(await writeResponse.json(), {
    savedStudentDocumentIds: ['vsrf-review-2-2026'],
  })

  const readResponse = await fetch(`${baseUrl}/api/student-materials`, { headers: session.headers() })
  assert.equal(readResponse.status, 200)
  assert.deepEqual(await readResponse.json(), {
    savedStudentDocumentIds: ['vsrf-review-2-2026'],
  })
})

test('student-material route rejects IDs outside the document catalog', async () => {
  let writeCalled = false
  const session = createTestSession()
  const baseUrl = await startServer({
    authStorage: session.authStorage,
    store: {
      readSavedStudentDocumentIds: async () => [],
      writeSavedStudentDocumentIds: async () => { writeCalled = true },
    },
    logger: { error() {} },
  })

  const response = await fetch(`${baseUrl}/api/student-materials`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...session.headers(true, baseUrl) },
    body: JSON.stringify({ savedStudentDocumentIds: ['../../another-file'] }),
  })
  assert.equal(response.status, 400)
  assert.equal(writeCalled, false)
})

test('missing server configuration returns an explicit service error', async () => {
  const baseUrl = await startServer({ store: null, logger: { error() {} } })
  const response = await fetch(`${baseUrl}/api/tracked-cases`)

  assert.equal(response.status, 503)
  assert.match((await response.json()).error, /storage is not configured/)
})

test('case search route passes participant INNs to DataNewton', async () => {
  let receivedFilter
  const baseUrl = await startServer({
    store: null,
    dataNewton: {
      search: async (filter) => {
        receivedFilter = filter
        return [{ id: 'А40-11834/2026' }]
      },
    },
    logger: { error() {} },
  })

  const response = await fetch(`${baseUrl}/api/cases/search?q=7707083893`)

  assert.equal(response.status, 200)
  assert.deepEqual(receivedFilter, { participant: '7707083893' })
  assert.deepEqual(await response.json(), {
    source: 'datanewton',
    cases: [{ id: 'А40-11834/2026' }],
  })
})

test('case search route allows 60 requests and rejects the 61st before DataNewton', async () => {
  let calls = 0
  const baseUrl = await startServer({
    store: null,
    rateLimiter: createRateLimiter(),
    dataNewton: {
      search: async () => {
        calls += 1
        return []
      },
    },
    logger: { error() {} },
  })

  for (let attempt = 0; attempt < 60; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/cases/search?q=7707083893`)
    assert.equal(response.status, 200)
  }

  const response = await fetch(`${baseUrl}/api/cases/search?q=7707083893`)
  assert.equal(response.status, 429)
  assert.deepEqual(await response.json(), { error: 'Too many requests. Try again later.' })
  assert.equal(calls, 60)
})

test('case search rate limit uses the socket address instead of X-Forwarded-For', async () => {
  const baseUrl = await startServer({
    store: null,
    rateLimiter: createRateLimiter(),
    dataNewton: { search: async () => [] },
    logger: { error() {} },
  })

  for (let attempt = 0; attempt < 60; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/cases/search?q=7707083893`, {
      headers: { 'X-Forwarded-For': `198.51.100.${attempt + 1}` },
    })
    assert.equal(response.status, 200)
  }

  const response = await fetch(`${baseUrl}/api/cases/search?q=7707083893`, {
    headers: { 'X-Forwarded-For': '203.0.113.99' },
  })
  assert.equal(response.status, 429)
})

test('case search route applies the rate limit in demo mode', async () => {
  const baseUrl = await startServer({
    store: null,
    rateLimiter: createRateLimiter(),
    logger: { error() {} },
  })

  for (let attempt = 0; attempt < 60; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/cases/search?q=ООО`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { source: 'demo' })
  }

  const response = await fetch(`${baseUrl}/api/cases/search?q=ООО`)
  assert.equal(response.status, 429)
})

test('case search route passes case numbers to DataNewton', async () => {
  let receivedFilter
  const baseUrl = await startServer({
    store: null,
    dataNewton: {
      search: async (filter) => {
        receivedFilter = filter
        return []
      },
    },
    logger: { error() {} },
  })

  const response = await fetch(`${baseUrl}/api/cases/search?q=%D0%9040-11834%2F2026`)

  assert.equal(response.status, 200)
  assert.deepEqual(receivedFilter, { case_num: 'A40-11834/2026' })
})

test('case search route accepts Latin A and normalizes Cyrillic А for DataNewton', async () => {
  const receivedFilters = []
  const baseUrl = await startServer({
    store: null,
    dataNewton: {
      search: async (filter) => {
        receivedFilters.push(filter)
        return []
      },
    },
    logger: { error() {} },
  })

  for (const value of ['A43-19656/2015', 'А43-19656/2015']) {
    const response = await fetch(`${baseUrl}/api/cases/search?q=${encodeURIComponent(value)}`)
    assert.equal(response.status, 200)
  }

  assert.deepEqual(receivedFilters, [
    { case_num: 'A43-19656/2015' },
    { case_num: 'A43-19656/2015' },
  ])
})

test('case search route rejects malformed case numbers before DataNewton', async () => {
  let called = false
  const baseUrl = await startServer({
    store: null,
    dataNewton: { search: async () => { called = true; return [] } },
    logger: { error() {} },
  })

  for (const value of ['A4-1000/2024', 'A40-1000/24', 'A40-1000-2024', 'B40-1000/2024']) {
    const response = await fetch(`${baseUrl}/api/cases/search?q=${encodeURIComponent(value)}`)
    assert.equal(response.status, 400)
  }

  assert.equal(called, false)
})

test('case search route selects demo mode without a configured API client', async () => {
  const baseUrl = await startServer({ store: null, logger: { error() {} } })
  const response = await fetch(`${baseUrl}/api/cases/search?q=ООО`)

  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { source: 'demo' })
})

test('case search route rejects unsupported queries before calling DataNewton', async () => {
  let called = false
  const baseUrl = await startServer({
    store: null,
    dataNewton: { search: async () => { called = true; return [] } },
    logger: { error() {} },
  })

  const response = await fetch(`${baseUrl}/api/cases/search?q=ООО`)

  assert.equal(response.status, 400)
  assert.equal(called, false)
})

test('case search route does not log or return provider error details', async () => {
  const logged = []
  const baseUrl = await startServer({
    store: null,
    dataNewton: {
      search: async () => { throw new Error('provider response includes private-key') },
    },
    logger: { error: (...args) => logged.push(args.join(' ')) },
  })

  const response = await fetch(`${baseUrl}/api/cases/search?q=7707083893`)
  const body = await response.text()

  assert.equal(response.status, 502)
  assert.equal(body.includes('private-key'), false)
  assert.equal(logged.join(' ').includes('private-key'), false)
})

test('Yandex Disk client restricts reads and writes to its app-folder JSON file', async () => {
  const requests = []
  const store = createYandexDiskStore('test-token', async (url, options = {}) => {
    const parsedUrl = new URL(url)
    requests.push({ url: parsedUrl, options })

    if (parsedUrl.hostname === 'cloud-api.yandex.net') {
      assert.equal(options.headers.Authorization, 'OAuth test-token')
      assert.equal(parsedUrl.searchParams.get('path'), 'app:/tracked-cases.json')
      if (parsedUrl.pathname.endsWith('/resources/download')) {
        return Response.json({ href: 'https://download.example/file' })
      }
      if (parsedUrl.pathname.endsWith('/resources/upload')) {
        assert.equal(parsedUrl.searchParams.get('overwrite'), 'true')
        return Response.json({ href: 'https://upload.example/file' })
      }
    }

    assert.equal(options.headers?.Authorization, undefined)
    if (parsedUrl.hostname === 'download.example') {
      return Response.json({ version: 1, trackedCaseIds: [] })
    }
    return new Response(null, { status: 201 })
  })

  await store.writeTrackedCaseIds(['А40-11834/2026'])
  assert.deepEqual(requests.map(({ url }) => url.hostname), [
    'cloud-api.yandex.net',
    'download.example',
    'cloud-api.yandex.net',
    'upload.example',
  ])
})

test('Yandex Disk client reads the stored JSON without sending OAuth to its signed URL', async () => {
  const store = createYandexDiskStore('test-token', async (url, options = {}) => {
    const parsedUrl = new URL(url)
    if (parsedUrl.hostname === 'cloud-api.yandex.net') {
      assert.equal(options.headers.Authorization, 'OAuth test-token')
      assert.equal(parsedUrl.searchParams.get('path'), 'app:/tracked-cases.json')
      return Response.json({ href: 'https://download.example/file' })
    }

    assert.equal(parsedUrl.hostname, 'download.example')
    assert.equal(options.headers?.Authorization, undefined)
    return Response.json({ version: 1, trackedCaseIds: ['А40-11834/2026'] })
  })

  assert.deepEqual(await store.readTrackedCaseIds(), ['А40-11834/2026'])
})

test('Yandex Disk updates student materials without replacing tracked cases', async () => {
  let uploadedDocument
  const store = createYandexDiskStore('test-token', async (url, options = {}) => {
    const parsedUrl = new URL(url)
    if (parsedUrl.hostname === 'cloud-api.yandex.net') {
      if (parsedUrl.pathname.endsWith('/resources/download')) {
        return Response.json({ href: 'https://download.example/file' })
      }
      if (parsedUrl.pathname.endsWith('/resources/upload')) {
        return Response.json({ href: 'https://upload.example/file' })
      }
    }
    if (parsedUrl.hostname === 'download.example') {
      assert.equal(options.headers?.Authorization, undefined)
      return Response.json({
        version: 1,
        trackedCaseIds: ['А40-11834/2026'],
      })
    }
    uploadedDocument = JSON.parse(options.body)
    return new Response(null, { status: 201 })
  })

  await store.writeSavedStudentDocumentIds(['vsrf-plenum-27-2018'])
  assert.deepEqual(uploadedDocument, {
    version: 1,
    trackedCaseIds: ['А40-11834/2026'],
    savedStudentDocumentIds: ['vsrf-plenum-27-2018'],
  })
})

test('missing remote JSON file is initialized with an empty tracked list', async () => {
  const uploaded = []
  const store = createYandexDiskStore('test-token', async (url, options = {}) => {
    const parsedUrl = new URL(url)
    if (parsedUrl.pathname.endsWith('/resources/download')) {
      return new Response(null, { status: 404 })
    }
    if (parsedUrl.pathname.endsWith('/resources/upload')) {
      return Response.json({ href: 'https://upload.example/file' })
    }
    uploaded.push(JSON.parse(options.body))
    return new Response(null, { status: 201 })
  })

  assert.deepEqual(await store.readTrackedCaseIds(), [])
  assert.deepEqual(uploaded, [{ version: 1, trackedCaseIds: [] }])
})
