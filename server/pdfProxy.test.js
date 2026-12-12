import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import { afterEach, test } from 'node:test'
import { createAppServer } from './app.js'
import { createPdfProxy } from './pdfProxy.js'

const DOCUMENT_URL = 'https://kad.arbitr.ru/Document/Pdf/123'
const publicAddresses = [{ address: '93.184.216.34', family: 4 }]
const servers = new Set()

function upstreamResponse(statusCode, headers = {}, body = '%PDF-1.7') {
  return {
    statusCode,
    headers,
    body: Readable.from(body ? [Buffer.from(body)] : []),
  }
}

async function startServer(proxyOptions = {}) {
  const server = createAppServer({
    store: null,
    dataNewton: null,
    pdfProxy: createPdfProxy({
      logger: { info() {} },
      resolveHostImpl: async () => publicAddresses,
      ...proxyOptions,
    }),
    logger: { error() {} },
  })
  servers.add(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}

function proxyUrl(baseUrl, documentUrl = DOCUMENT_URL) {
  const url = new URL('/api/documents/pdf', baseUrl)
  url.searchParams.set('url', documentUrl)
  return url
}

afterEach(async () => {
  await Promise.all([...servers].map((server) => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })))
  servers.clear()
})

test('PDF proxy streams the PDF and forwards supported response headers', async () => {
  let upstreamRequest
  const baseUrl = await startServer({
    requestImpl: async (url, options) => {
      upstreamRequest = { url, options }
      return upstreamResponse(200, {
        'content-type': 'application/pdf',
        'content-length': '8',
        'accept-ranges': 'bytes',
      }, '%PDF-1.7')
    },
  })

  const response = await fetch(proxyUrl(baseUrl), {
    headers: {
      Cookie: 'browser-session',
      Authorization: 'browser-auth',
    },
  })

  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-security-policy')?.includes("worker-src 'self' blob:"), true)
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(response.headers.get('x-frame-options'), 'DENY')
  assert.equal(response.headers.get('strict-transport-security'), null)
  assert.equal(response.headers.get('content-type'), 'application/pdf')
  assert.equal(response.headers.get('content-length'), '8')
  assert.equal(response.headers.get('accept-ranges'), 'bytes')
  assert.equal(await response.text(), '%PDF-1.7')
  assert.equal(upstreamRequest.url.href, DOCUMENT_URL)
  assert.deepEqual(upstreamRequest.options.headers, { Accept: 'application/pdf' })
})

test('PDF proxy forwards Range and preserves a 206 Partial Content response', async () => {
  let forwardedRange
  const baseUrl = await startServer({
    requestImpl: async (_url, { headers }) => {
      forwardedRange = headers.Range
      return upstreamResponse(206, {
        'content-type': 'application/pdf',
        'content-length': '10',
        'content-range': 'bytes 10-19/100',
        'accept-ranges': 'bytes',
      }, '0123456789')
    },
  })

  const response = await fetch(proxyUrl(baseUrl), {
    headers: { Range: 'bytes=10-19' },
  })

  assert.equal(forwardedRange, 'bytes=10-19')
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-length'), '10')
  assert.equal(response.headers.get('content-range'), 'bytes 10-19/100')
  assert.equal(response.headers.get('accept-ranges'), 'bytes')
  assert.equal(await response.text(), '0123456789')
})

for (const statusCode of [403, 404]) {
  test(`PDF proxy preserves an upstream ${statusCode} response`, async () => {
    const logs = []
    const baseUrl = await startServer({
      logger: { info: (...entry) => logs.push(entry) },
      requestImpl: async () => upstreamResponse(statusCode, {
        'content-type': 'text/plain',
        'content-length': '9',
      }, 'not found'),
    })

    const response = await fetch(proxyUrl(baseUrl))

    assert.equal(response.status, statusCode)
    assert.equal(response.headers.get('content-type'), 'text/plain')
    assert.equal(await response.text(), 'not found')
    assert.equal(logs[0][1].sourceStatus, statusCode)
    assert.equal(logs[0][1].reason, `upstream_http_${statusCode}`)
  })
}

test('PDF proxy logs source details and redacts URL query values', async () => {
  const logs = []
  const secretParameter = 'private-document-signature'
  const signedUrl = new URL(DOCUMENT_URL)
  signedUrl.searchParams.set('signature', secretParameter)
  const baseUrl = await startServer({
    logger: { info: (...entry) => logs.push(entry) },
    requestImpl: async () => upstreamResponse(200, {
      'content-type': 'application/pdf',
      'content-length': '8',
      'accept-ranges': 'bytes',
    }),
  })

  const response = await fetch(proxyUrl(baseUrl, signedUrl.href))
  await response.arrayBuffer()

  assert.equal(logs.length, 1)
  assert.deepEqual(logs[0][1], {
    requestedUrl: 'https://kad.arbitr.ru/Document/Pdf/123?[redacted]',
    finalUrl: 'https://kad.arbitr.ru/Document/Pdf/123?[redacted]',
    sourceStatus: 200,
    contentType: 'application/pdf',
    contentLength: '8',
    rangeRequested: false,
    reason: 'source_response_streamed',
  })
  assert.equal(JSON.stringify(logs).includes(secretParameter), false)
})

test('PDF proxy rejects a non-PDF source response and logs the reason', async () => {
  const logs = []
  const baseUrl = await startServer({
    logger: { info: (...entry) => logs.push(entry) },
    requestImpl: async () => upstreamResponse(200, {
      'content-type': 'text/html',
      'content-length': '9',
    }, '<html />'),
  })

  const response = await fetch(proxyUrl(baseUrl))

  assert.equal(response.status, 502)
  assert.deepEqual(logs[0][1], {
    requestedUrl: 'https://kad.arbitr.ru/Document/Pdf/123',
    finalUrl: 'https://kad.arbitr.ru/Document/Pdf/123',
    sourceStatus: 200,
    contentType: 'text/html',
    contentLength: '9',
    rangeRequested: false,
    reason: 'unexpected_content_type',
  })
})

test('PDF proxy rejects a malformed PDF body before streaming it', async () => {
  const logs = []
  const baseUrl = await startServer({
    logger: { info: (...entry) => logs.push(entry) },
    requestImpl: async () => upstreamResponse(200, {
      'content-type': 'application/pdf',
      'content-length': '10',
    }, 'not-a-pdf'),
  })

  const response = await fetch(proxyUrl(baseUrl))

  assert.equal(response.status, 502)
  assert.match((await response.json()).error, /invalid PDF/u)
  assert.equal(logs[0][1].reason, 'invalid_pdf')
})

test('PDF proxy preserves an upstream 5xx response without treating it as a PDF', async () => {
  const logs = []
  const baseUrl = await startServer({
    logger: { info: (...entry) => logs.push(entry) },
    requestImpl: async () => upstreamResponse(503, {
      'content-type': 'text/plain',
      'content-length': '19',
    }, 'service unavailable'),
  })

  const response = await fetch(proxyUrl(baseUrl))

  assert.equal(response.status, 503)
  assert.equal(await response.text(), 'service unavailable')
  assert.equal(logs[0][1].reason, 'upstream_http_503')
})

test('PDF proxy rejects a hostname outside the allowlist without making an upstream request', async () => {
  let requested = false
  const baseUrl = await startServer({
    requestImpl: async () => {
      requested = true
      return upstreamResponse(200)
    },
  })

  const response = await fetch(proxyUrl(baseUrl, 'https://example.com/document.pdf'))

  assert.equal(response.status, 403)
  assert.equal(requested, false)
})

test('PDF proxy rejects private DNS addresses before making an upstream request', async () => {
  const logs = []
  let requested = false
  const baseUrl = await startServer({
    logger: { info: (...entry) => logs.push(entry) },
    resolveHostImpl: async () => [{ address: '127.0.0.1', family: 4 }],
    requestImpl: async () => {
      requested = true
      return upstreamResponse(200)
    },
  })

  const response = await fetch(proxyUrl(baseUrl), {
    headers: { Range: 'bytes=0-4' },
  })

  assert.equal(response.status, 403)
  assert.equal(requested, false)
  assert.equal(logs[0][1].rangeRequested, true)
  assert.equal(logs[0][1].sourceStatus, null)
  assert.equal(logs[0][1].reason, 'non_public_dns_address')
})

test('PDF proxy rejects non-standard ports and invalid Range headers', async () => {
  let upstreamRequested = false
  const baseUrl = await startServer({
    maxResponseBytes: 8,
    requestImpl: async () => {
      upstreamRequested = true
      return upstreamResponse(200)
    },
  })

  const portResponse = await fetch(proxyUrl(baseUrl, 'https://kad.arbitr.ru:8443/document.pdf'))
  const rangeResponse = await fetch(proxyUrl(baseUrl), {
    headers: { Range: 'bytes=0-5,10-15' },
  })
  const oversizedRangeResponse = await fetch(proxyUrl(baseUrl), {
    headers: { Range: 'bytes=0-8' },
  })

  assert.equal(portResponse.status, 403)
  assert.equal(rangeResponse.status, 416)
  assert.equal(oversizedRangeResponse.status, 416)
  assert.equal(upstreamRequested, false)
})

test('PDF proxy blocks redirects to hosts outside the allowlist', async () => {
  let requestCount = 0
  const baseUrl = await startServer({
    requestImpl: async () => {
      requestCount += 1
      const location = requestCount === 1
        ? '/redirected.pdf'
        : 'https://example.com/redirected.pdf'
      return upstreamResponse(302, { location }, '')
    },
  })

  const response = await fetch(proxyUrl(baseUrl))

  assert.equal(response.status, 403)
  assert.equal(requestCount, 2)
})

test('PDF proxy rejects a response that exceeds the configured size limit', async () => {
  let requestedBody
  const baseUrl = await startServer({
    maxResponseBytes: 8,
    requestImpl: async () => {
      requestedBody = upstreamResponse(200, {
        'content-type': 'application/pdf',
        'content-length': '9',
      }, '123456789')
      return requestedBody
    },
  })

  const response = await fetch(proxyUrl(baseUrl))

  assert.equal(response.status, 413)
  assert.equal(requestedBody.body.destroyed, true)
})

test('PDF proxy stops a streamed response that exceeds the size limit without a length header', async () => {
  const baseUrl = await startServer({
    maxResponseBytes: 8,
    requestImpl: async () => upstreamResponse(200, {
      'content-type': 'application/pdf',
    }, '%PDF-1234'),
  })

  await assert.rejects(fetch(proxyUrl(baseUrl)))
})

test('PDF proxy times out an upstream that does not respond', async () => {
  const baseUrl = await startServer({
    requestTimeoutMs: 20,
    requestImpl: async () => new Promise(() => {}),
  })

  const response = await fetch(proxyUrl(baseUrl))

  assert.equal(response.status, 504)
  assert.match((await response.json()).error, /timed out/u)
})

test('PDF proxy times out while streaming a response', async () => {
  const baseUrl = await startServer({
    requestTimeoutMs: 20,
    requestImpl: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'application/pdf' },
      body: new Readable({ read() {} }),
    }),
  })

  const response = await fetch(proxyUrl(baseUrl))
  assert.equal(response.status, 504)
  assert.match((await response.json()).error, /timed out/u)
})

test('PDF proxy limits request frequency per client', async () => {
  const baseUrl = await startServer({
    maxRequestsPerWindow: 1,
    requestImpl: async () => upstreamResponse(200),
  })

  const firstResponse = await fetch(proxyUrl(baseUrl))
  const secondResponse = await fetch(proxyUrl(baseUrl))

  assert.equal(firstResponse.status, 200)
  assert.equal(secondResponse.status, 429)
})
