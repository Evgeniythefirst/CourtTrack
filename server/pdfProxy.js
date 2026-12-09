import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const ALLOWED_HOSTNAME = 'kad.arbitr.ru'
const MAX_URL_LENGTH = 8192
const MAX_RESPONSE_BYTES = 40 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 20_000
const MAX_REDIRECTS = 3
const RATE_WINDOW_MS = 60_000
const MAX_REQUESTS_PER_WINDOW = 120
const MAX_ACTIVE_PER_IP = 4
const MAX_ACTIVE_REQUESTS = 20
const MAX_RATE_LIMIT_ENTRIES = 5000
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

class PdfProxyError extends Error {
  constructor(status, message, reason = 'request_rejected') {
    super(message)
    this.status = status
    this.reason = reason
  }
}

function isPublicAddress(address) {
  const version = isIP(address)
  if (version === 4) {
    const [first, second, third] = address.split('.').map(Number)
    return !(
      first === 0
      || first === 10
      || first === 127
      || first >= 224
      || (first === 100 && second >= 64 && second <= 127)
      || (first === 169 && second === 254)
      || (first === 172 && second >= 16 && second <= 31)
      || (first === 192 && (
        second === 0
        || second === 168
        || (second === 88 && third === 99)
      ))
      || (first === 198 && (
        second === 18
        || second === 19
        || (second === 51 && third === 100)
      ))
      || (first === 203 && second === 0 && third === 113)
    )
  }

  if (version !== 6) return false
  const parts = address.toLowerCase().split('::')
  const left = parts[0] ? parts[0].split(':') : []
  const right = parts[1] ? parts[1].split(':') : []
  const segments = parts.length === 1
    ? left
    : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
  const first = Number.parseInt(segments[0] || '0', 16)
  const second = Number.parseInt(segments[1] || '0', 16)
  return (first & 0xe000) === 0x2000
    && first !== 0x2002
    && first !== 0x3fff
    && !(first === 0x2001 && (second <= 0x01ff || second === 0x0db8))
}

async function resolveHost(hostname) {
  return dnsLookup(hostname, { all: true, verbatim: true })
}

function requestHttps(url, { headers, addresses, signal }) {
  return new Promise((resolve, reject) => {
    const lookup = (_hostname, options, callback) => {
      if (options?.all) {
        callback(null, addresses)
        return
      }
      const address = addresses[0]
      callback(null, address.address, address.family)
    }

    const request = httpsRequest({
      hostname: url.hostname,
      port: 443,
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      headers,
      lookup,
      servername: url.hostname,
      signal,
    }, resolve)
    request.once('error', reject)
    request.end()
  })
}

function readHeader(headers, name) {
  if (typeof headers?.get === 'function') return headers.get(name)
  return headers?.[name.toLowerCase()] ?? null
}

function destroyBody(body) {
  if (typeof body?.destroy === 'function') body.destroy()
  else if (typeof body?.cancel === 'function') void body.cancel()
}

function sendJson(response, status, message) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(JSON.stringify({ error: message }))
}

function safeUrlForLog(value) {
  try {
    const url = value instanceof URL ? value : new URL(value)
    return `${url.origin}${url.pathname}${url.search ? '?[redacted]' : ''}`
  } catch {
    return value ? '<invalid-url>' : null
  }
}

function isPdfContentType(value) {
  if (typeof value !== 'string') return false
  const mediaType = value.split(';', 1)[0].trim().toLowerCase()
  return ['application/pdf', 'application/octet-stream', 'application/x-pdf', 'binary/octet-stream']
    .includes(mediaType)
}

function validateUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_URL_LENGTH) {
    throw new PdfProxyError(400, 'The document URL is invalid.', 'invalid_url')
  }

  let url
  try {
    url = new URL(value)
  } catch {
    throw new PdfProxyError(400, 'The document URL is invalid.', 'invalid_url')
  }

  if (url.protocol !== 'https:') {
    throw new PdfProxyError(403, 'The document URL must use HTTPS.', 'https_required')
  }
  if (url.hostname.toLowerCase() !== ALLOWED_HOSTNAME || isIP(url.hostname)) {
    throw new PdfProxyError(403, 'The document host is not allowed.', 'host_not_allowed')
  }
  if (url.port && url.port !== '443') {
    throw new PdfProxyError(403, 'The document port is not allowed.', 'port_not_allowed')
  }
  if (url.username || url.password || url.hash) {
    throw new PdfProxyError(403, 'The document URL is not allowed.', 'url_components_not_allowed')
  }
  return url
}

function validateRange(value, maxBytes) {
  if (value === undefined) return undefined
  if (typeof value !== 'string'
    || value.length > 64
    || !/^bytes=(?:\d+-\d*|-\d+)$/iu.test(value)) {
    throw new PdfProxyError(416, 'The requested byte range is invalid.', 'invalid_range')
  }

  const range = value.slice('bytes='.length)
  const [start, end] = range.split('-')
  const startNumber = start ? Number(start) : undefined
  const endNumber = end ? Number(end) : undefined
  if ((start && !Number.isSafeInteger(startNumber))
    || (end && !Number.isSafeInteger(endNumber))
    || (!start && endNumber < 1)
    || (start && end && endNumber < startNumber)
    || (start && end && endNumber - startNumber + 1 > maxBytes)
    || (!start && endNumber > maxBytes)) {
    throw new PdfProxyError(416, 'The requested byte range is invalid.', 'invalid_range')
  }
  return value
}

function validateResponseHeaders(headers) {
  const contentType = readHeader(headers, 'content-type')
  const rawLength = readHeader(headers, 'content-length')
  const contentRange = readHeader(headers, 'content-range')
  const acceptRanges = readHeader(headers, 'accept-ranges')
  const result = {}

  if (typeof contentType === 'string' && contentType.length <= 256 && !/[\r\n]/u.test(contentType)) {
    result['Content-Type'] = contentType
  }
  if (typeof rawLength === 'string' && /^\d+$/u.test(rawLength)) {
    result['Content-Length'] = rawLength
  }
  if (typeof contentRange === 'string'
    && /^(?:bytes \d+-\d+\/(?:\d+|\*)|bytes \*\/\d+)$/iu.test(contentRange)) {
    result['Content-Range'] = contentRange
  }
  if (typeof acceptRanges === 'string' && /^(?:bytes|none)$/iu.test(acceptRanges)) {
    result['Accept-Ranges'] = acceptRanges
  }
  return { headers: result, rawLength, contentRange }
}

function createLimiter(options) {
  const rateLimits = new Map()
  const activeByIp = new Map()
  let activeRequests = 0

  function reserve(ip, now) {
    let bucket = rateLimits.get(ip)
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + RATE_WINDOW_MS }
    }
    if (bucket.count >= options.maxRequestsPerWindow) return false
    if (activeRequests >= options.maxActiveRequests) return false
    if ((activeByIp.get(ip) ?? 0) >= options.maxActivePerIp) return false

    if (!rateLimits.has(ip) && rateLimits.size >= MAX_RATE_LIMIT_ENTRIES) {
      for (const [key, entry] of rateLimits) {
        if (entry.resetAt <= now) rateLimits.delete(key)
      }
      if (rateLimits.size >= MAX_RATE_LIMIT_ENTRIES) return false
    }

    bucket.count += 1
    rateLimits.set(ip, bucket)
    activeByIp.set(ip, (activeByIp.get(ip) ?? 0) + 1)
    activeRequests += 1
    return true
  }

  function release(ip) {
    activeRequests -= 1
    const active = activeByIp.get(ip) ?? 0
    if (active <= 1) activeByIp.delete(ip)
    else activeByIp.set(ip, active - 1)
  }

  return { reserve, release }
}

function abortable(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason)

  let onAbort
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason ?? new Error('Request aborted.'))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([promise, aborted]).finally(() => {
    signal.removeEventListener('abort', onAbort)
  })
}

function responseSize(contentLength, contentRange, statusCode, maxBytes) {
  if (contentLength !== null && /^\d+$/u.test(contentLength)) {
    const length = Number(contentLength)
    if (!Number.isSafeInteger(length) || length > maxBytes) return true
  }
  if (statusCode === 206 && typeof contentRange === 'string') {
    const total = contentRange.match(/^bytes \d+-\d+\/(\d+)$/iu)?.[1]
    if (total && Number(total) > maxBytes) return true
  }
  return false
}

async function preparePdfBody(body, signal) {
  if (!body || typeof body[Symbol.asyncIterator] !== 'function') {
    throw new PdfProxyError(502, 'The document source returned an invalid body.', 'invalid_pdf_body')
  }

  const iterator = body[Symbol.asyncIterator]()
  const prefixParts = []
  let prefixLength = 0
  while (prefixLength < 5) {
    const next = await abortable(iterator.next(), signal)
    if (next.done) break
    const chunk = Buffer.from(next.value)
    prefixParts.push(chunk)
    prefixLength += chunk.length
  }

  const prefix = Buffer.concat(prefixParts)
  if (prefix.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new PdfProxyError(502, 'The document source returned an invalid PDF.', 'invalid_pdf')
  }

  async function* replayBody() {
    if (prefix.length > 0) yield prefix
    while (true) {
      const next = await abortable(iterator.next(), signal)
      if (next.done) return
      yield next.value
    }
  }

  return Readable.from(replayBody())
}

export function createPdfProxy({
  requestImpl = requestHttps,
  resolveHostImpl = resolveHost,
  maxResponseBytes = MAX_RESPONSE_BYTES,
  requestTimeoutMs = REQUEST_TIMEOUT_MS,
  maxRequestsPerWindow = MAX_REQUESTS_PER_WINDOW,
  maxActivePerIp = MAX_ACTIVE_PER_IP,
  maxActiveRequests = MAX_ACTIVE_REQUESTS,
  now = Date.now,
  logger = console,
} = {}) {
  const limiter = createLimiter({
    maxRequestsPerWindow,
    maxActivePerIp,
    maxActiveRequests,
  })

  return async function proxyPdf(request, response, requestUrl) {
    const values = requestUrl.searchParams.getAll('url')
    const requestedUrl = values.length === 1 ? safeUrlForLog(values[0]) : null
    let finalUrl = requestedUrl
    let sourceStatus = null
    let sourceContentType = null
    let sourceContentLength = null
    let logged = false
    const logRequest = (reason = null) => {
      if (logged || typeof logger?.info !== 'function') return
      logger.info('CourtTrack PDF proxy', {
        requestedUrl,
        finalUrl,
        sourceStatus,
        contentType: sourceContentType,
        contentLength: sourceContentLength,
        rangeRequested: Boolean(range),
        reason,
      })
      logged = true
    }

    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET')
      logRequest('method_not_allowed')
      sendJson(response, 405, 'Method not allowed.')
      return
    }

    let remoteUrl
    let range
    try {
      if (values.length !== 1) {
        throw new PdfProxyError(400, 'A single document URL is required.', 'url_count_invalid')
      }
      remoteUrl = validateUrl(values[0])
      range = validateRange(request.headers.range, maxResponseBytes)
      finalUrl = safeUrlForLog(remoteUrl)
    } catch (error) {
      logRequest(error.reason ?? 'invalid_request')
      sendJson(response, error.status ?? 400, error.message)
      return
    }

    const ip = request.socket.remoteAddress ?? 'unknown'
    if (!limiter.reserve(ip, now())) {
      response.setHeader('Retry-After', '60')
      logRequest('rate_limit')
      sendJson(response, 429, 'Too many document requests.')
      return
    }

    const controller = new AbortController()
    let timedOut = false
    let clientDisconnected = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('Document request timed out.'))
    }, requestTimeoutMs)
    timeout.unref?.()

    const abortOnDisconnect = () => {
      if (!response.writableEnded) {
        clientDisconnected = true
        controller.abort(new Error('Client disconnected.'))
      }
    }
    request.once('aborted', abortOnDisconnect)
    response.once('close', abortOnDisconnect)

    let upstream
    let body
    try {
      for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
        finalUrl = safeUrlForLog(remoteUrl)
        const addresses = await abortable(
          Promise.resolve().then(() => resolveHostImpl(remoteUrl.hostname)),
          controller.signal,
        )
        if (!Array.isArray(addresses)
          || addresses.length === 0
          || addresses.some(({ address }) => !isPublicAddress(address))) {
          throw new PdfProxyError(403, 'The document host resolved to a prohibited address.', 'non_public_dns_address')
        }

        const headers = { Accept: 'application/pdf' }
        if (range) headers.Range = range
        const pending = Promise.resolve().then(() => requestImpl(remoteUrl, {
          headers,
          addresses,
          signal: controller.signal,
        }))
        pending.then((lateResponse) => {
          if (controller.signal.aborted) destroyBody(lateResponse?.body)
        }, () => {})
        upstream = await abortable(pending, controller.signal)
        sourceStatus = upstream.statusCode
        const sourceHeaders = validateResponseHeaders(upstream.headers)
        sourceContentType = sourceHeaders.headers['Content-Type'] ?? null
        sourceContentLength = sourceHeaders.headers['Content-Length'] ?? null

        if (!REDIRECT_STATUSES.has(upstream.statusCode)) break

        const location = readHeader(upstream.headers, 'location')
        destroyBody(upstream.body)
        if (!location) {
          throw new PdfProxyError(502, 'The document server returned an invalid redirect.', 'redirect_location_missing')
        }

        let nextUrl
        try {
          nextUrl = new URL(location, remoteUrl)
          finalUrl = safeUrlForLog(nextUrl)
          nextUrl = validateUrl(nextUrl.href)
        } catch {
          throw new PdfProxyError(403, 'The document server redirected to a prohibited host.', 'redirect_host_not_allowed')
        }
        if (redirects === MAX_REDIRECTS) {
          throw new PdfProxyError(502, 'The document server redirected too many times.', 'redirect_limit')
        }
        remoteUrl = nextUrl
      }

      const statusCode = upstream?.statusCode
      if (!Number.isInteger(statusCode) || statusCode < 200 || statusCode > 599) {
        destroyBody(upstream?.body)
        throw new PdfProxyError(502, 'The document server returned an invalid response.', 'upstream_response_invalid')
      }

      const { headers, rawLength, contentRange } = validateResponseHeaders(upstream.headers)
      if ((statusCode === 200 || statusCode === 206)
        && sourceContentType
        && !isPdfContentType(sourceContentType)) {
        destroyBody(upstream.body)
        logRequest('unexpected_content_type')
        sendJson(response, 502, 'The document source returned a non-PDF response.')
        return
      }
      if (responseSize(rawLength, contentRange, statusCode, maxResponseBytes)) {
        destroyBody(upstream.body)
        logRequest('response_size_limit')
        sendJson(response, 413, 'The document exceeds the allowed size.')
        return
      }

      body = statusCode === 200
        ? await preparePdfBody(upstream.body, controller.signal)
        : upstream.body

      response.writeHead(statusCode, {
        ...headers,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })

      let transferred = 0
      const sizeLimiter = new Transform({
        transform(chunk, encoding, callback) {
          transferred += chunk.length
          if (transferred > maxResponseBytes) {
            callback(new PdfProxyError(413, 'The document exceeds the allowed size.', 'response_size_limit'))
            return
          }
          callback(null, chunk)
        },
      })
      await pipeline(body, sizeLimiter, response, { signal: controller.signal })
      logRequest(statusCode === 200 || statusCode === 206 ? 'source_response_streamed' : `upstream_http_${statusCode}`)
    } catch (error) {
      destroyBody(upstream?.body)
      if (body && body !== upstream?.body) destroyBody(body)
      const reason = clientDisconnected
        ? 'client_disconnected'
        : timedOut
        ? 'timeout'
        : error instanceof PdfProxyError
          ? error.reason
          : 'upstream_failure'
      logRequest(reason)
      if (response.destroyed || response.writableEnded) return
      if (response.headersSent) {
        response.destroy()
        return
      }
      const status = timedOut
        ? 504
        : error instanceof PdfProxyError
          ? error.status
          : 502
      const message = timedOut
        ? 'The document request timed out.'
        : error instanceof PdfProxyError
          ? error.message
          : 'The document could not be loaded.'
      sendJson(response, status, message)
    } finally {
      clearTimeout(timeout)
      request.removeListener('aborted', abortOnDisconnect)
      response.removeListener('close', abortOnDisconnect)
      limiter.release(ip)
    }
  }
}
