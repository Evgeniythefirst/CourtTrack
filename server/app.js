import { createServer } from 'node:http'
import { createHmac, randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import {
  isValidCaseNumber,
  normalizeCaseNumber,
  validateTrackedCaseIds,
} from './trackedCases.js'
import { validateSavedStudentDocumentIds } from './studentMaterials.js'
import { getSafePostgresErrorDetails } from './postgres.js'

const API_PATH = '/api/tracked-cases'
const CASE_SEARCH_PATH = '/api/cases/search'
const PDF_PROXY_PATH = '/api/documents/pdf'
const STUDENT_MATERIALS_PATH = '/api/student-materials'
const AUTH_PATH = '/api/auth'
const MAX_REQUEST_SIZE = 16 * 1024
const INN_PATTERN = /^(?:\d{10}|\d{12})$/u
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000
const RATE_LIMIT_MAX_ATTEMPTS = 10
const CASE_SEARCH_RATE_LIMIT_MAX_ATTEMPTS = 60
const AUTH_SOCKET_RATE_LIMIT_MAX_ATTEMPTS = 1000
const CSRF_HEADER = 'x-csrf-token'
const CSRF_COOKIE = 'courttrack-csrf'

export function configureHttpTimeouts(server) {
  server.requestTimeout = 120_000
  server.headersTimeout = 15_000
  server.keepAliveTimeout = 5_000
  return server
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "media-src 'self' blob:",
  "frame-src 'none'",
  "frame-ancestors 'none'",
].join('; ')

function setSecurityHeaders(response, isProduction) {
  response.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY)
  response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  response.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), accelerometer=(), gyroscope=(), magnetometer=(), midi=()',
  )
  response.setHeader('X-Frame-Options', 'DENY')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  if (isProduction) response.setHeader('Strict-Transport-Security', 'max-age=31536000')
}

class RequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const STATIC_CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

async function serveStatic(response, requestPath, staticDir) {
  let pathname
  try {
    pathname = decodeURIComponent(requestPath)
  } catch {
    sendJson(response, 400, { error: 'Invalid URL encoding.' })
    return true
  }

  const root = resolve(staticDir)
  const relativePath = pathname === '/' ? 'index.html' : pathname.slice(1)
  const candidate = resolve(root, relativePath)
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
    sendJson(response, 400, { error: 'Invalid static file path.' })
    return true
  }

  let filePath = candidate
  try {
    const fileStat = await stat(filePath)
    if (!fileStat.isFile()) throw Object.assign(new Error(), { code: 'ENOENT' })
  } catch (error) {
    if (extname(pathname)) {
      if (error.code === 'ENOENT') {
        sendJson(response, 404, { error: 'Not found.' })
        return true
      }
      throw error
    }
    filePath = resolve(root, 'index.html')
  }

  let body
  try {
    body = await readFile(filePath)
  } catch (error) {
    if (error.code === 'ENOENT') {
      sendJson(response, 404, { error: 'Not found.' })
      return true
    }
    throw error
  }

  const contentType = STATIC_CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
  response.writeHead(200, {
    'Cache-Control': extname(filePath) === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    'Content-Length': body.byteLength,
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(body)
  return true
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(JSON.stringify(value))
}

function parseCookies(request) {
  return Object.fromEntries((request.headers.cookie ?? '').split(';').flatMap((part) => {
    const separator = part.indexOf('=')
    if (separator < 0) return []
    try {
      return [[part.slice(0, separator).trim(), decodeURIComponent(part.slice(separator + 1).trim())]]
    } catch {
      return []
    }
  }))
}

function appendSetCookie(response, value) {
  const current = response.getHeader('Set-Cookie')
  response.setHeader('Set-Cookie', current ? [...current, value] : [value])
}

function sessionCookieName(isProduction) {
  return isProduction ? '__Host-courttrack-session' : 'courttrack-session'
}

function sessionCookie(value, { isProduction, maxAge = SESSION_TTL_SECONDS } = {}) {
  const attributes = [
    `${sessionCookieName(isProduction)}=${encodeURIComponent(value)}`,
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
  ]
  if (isProduction) attributes.push('Secure')
  return attributes.join('; ')
}

function csrfCookie(value, { isProduction, maxAge = SESSION_TTL_SECONDS } = {}) {
  const secure = isProduction ? '; Secure' : ''
  return `${CSRF_COOKIE}=${encodeURIComponent(value)}; Max-Age=${maxAge}; SameSite=Lax; Path=/${secure}`
}

function checkOrigin(request, expectedOrigin) {
  const origin = request.headers.origin
  if (!origin) return false
  try {
    return new URL(origin).origin === expectedOrigin
  } catch {
    return false
  }
}

export function createRateLimiter({ now = () => Date.now(), windowMs = RATE_LIMIT_WINDOW_MS, maxAttempts = RATE_LIMIT_MAX_ATTEMPTS } = {}) {
  const attempts = new Map()
  return {
    allow(key, options = {}) {
      const current = now()
      const bucketWindowMs = options.windowMs ?? windowMs
      const bucketMaxAttempts = options.maxAttempts ?? maxAttempts
      const recent = (attempts.get(key) ?? []).filter((timestamp) => current - timestamp < bucketWindowMs)
      if (recent.length >= bucketMaxAttempts) {
        attempts.set(key, recent)
        return false
      }
      recent.push(current)
      attempts.set(key, recent)
      return true
    },
  }
}

function clientKey(request, route) {
  return `${route}:socket:${request.socket.remoteAddress || 'unknown'}`
}

function emailRateLimitKey(email, secret) {
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : ''
  return createHmac('sha256', secret).update(normalizedEmail, 'utf8').digest('hex')
}

function publicUser(user) {
  return { email: user.email }
}

function safeErrorLocation(error) {
  const stack = typeof error?.stack === 'string' ? error.stack : ''
  const match = stack.match(/(?:^|[\\/])([^\\/\s)]+):(\d+):(\d+)/u)
  return match ? `${match[1]}:${match[2]}:${match[3]}` : undefined
}

function safeOperationError(error, stage) {
  return {
    stage,
    source: safeErrorLocation(error),
    ...getSafePostgresErrorDetails(error),
  }
}

function isAuthenticationServiceUnavailableError(error) {
  const postgresAvailabilityCodes = new Set([
    '08000', '08001', '08003', '08004', '08006', '08007', '08P01',
    '40001', '40P01', '53300', '55006', '57P01', '57P02', '57P03',
  ])
  return error?.name === 'AuthStorageError'
    || postgresAvailabilityCodes.has(error?.code)
    || ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'].includes(error?.code)
}

async function readRequestArray(request, property, validate, invalidMessage) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_REQUEST_SIZE) {
      throw new RequestError(413, 'Request body is too large.')
    }
    chunks.push(chunk)
  }

  let value
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestError(400, 'Request body must be valid JSON.')
  }

  if (!value || Array.isArray(value) || typeof value !== 'object'
    || Object.keys(value).length !== 1 || !Object.hasOwn(value, property)) {
    throw new RequestError(400, 'Request body has an invalid shape.')
  }
  try {
    return validate(value[property])
  } catch {
    throw new RequestError(400, invalidMessage)
  }
}

async function readJsonObject(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_REQUEST_SIZE) throw new RequestError(413, 'Request body is too large.')
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error()
    return value
  } catch {
    throw new RequestError(400, 'Request body must be valid JSON.')
  }
}

export function createAppServer({
  store,
  authStorage,
  dataNewton,
  pdfProxy,
  staticDir,
  logger = console,
  isProduction = process.env.NODE_ENV === 'production',
  origin,
  rateLimiter = createRateLimiter(),
  rateLimitSecret = randomBytes(32).toString('base64url'),
}) {
  let writeQueue = Promise.resolve()

  function allowedOrigin(request) {
    const configuredOrigin = typeof origin === 'function' ? origin(request) : origin
    if (configuredOrigin) return checkOrigin(request, configuredOrigin)
    const requestOrigin = request.headers.origin
    if (!requestOrigin) return false
    try {
      return new URL(requestOrigin).host === request.headers.host
        && new URL(requestOrigin).protocol === (isProduction ? 'https:' : 'http:')
    } catch {
      return false
    }
  }

  async function getAuthenticatedSession(request, response, { mutate = false } = {}) {
    if (!authStorage) {
      sendJson(response, 503, { error: 'Authentication storage is not configured.' })
      return null
    }

    const cookies = parseCookies(request)
    const sessionId = cookies[sessionCookieName(isProduction)]
    if (!sessionId) {
      sendJson(response, 401, { error: 'Authentication required.' })
      return null
    }

    let session
    try {
      session = await authStorage.findSession(sessionId)
    } catch (error) {
      logger.error('CourtTrack session lookup failed.', {
        operation: 'findSession',
        ...safeOperationError(error),
      })
      sendJson(response, 503, { error: 'Authentication service is unavailable.' })
      return null
    }
    if (!session) {
      sendJson(response, 401, { error: 'Authentication required.' })
      return null
    }
    if (mutate) {
      if (!allowedOrigin(request)) {
        sendJson(response, 403, { error: 'Origin is not allowed.' })
        return null
      }
      const csrfToken = request.headers[CSRF_HEADER]
      if (!authStorage.verifyCsrfToken(session, csrfToken)) {
        sendJson(response, 403, { error: 'CSRF validation failed.' })
        return null
      }
    }
    return { session, sessionId }
  }

  return createServer(async (request, response) => {
    setSecurityHeaders(response, isProduction)
    const url = new URL(request.url, 'http://127.0.0.1')
    if (url.pathname.startsWith(`${AUTH_PATH}/`)) {
      if (!['POST', 'GET'].includes(request.method)) {
        response.setHeader('Allow', 'GET, POST')
        sendJson(response, 405, { error: 'Method not allowed.' })
        return
      }
      const authRoute = url.pathname.slice(AUTH_PATH.length)
      if (!authStorage) {
        sendJson(response, 503, { error: 'Authentication storage is not configured.' })
        return
      }

      if (authRoute === '/me' && request.method === 'GET') {
        const authenticated = await getAuthenticatedSession(request, response)
        if (!authenticated) return
        sendJson(response, 200, { user: publicUser(authenticated.session) })
        return
      }

      if (!['/register', '/login', '/logout'].includes(authRoute) || request.method !== 'POST') {
        sendJson(response, 404, { error: 'Not found.' })
        return
      }
      if (authRoute !== '/logout' && !allowedOrigin(request)) {
        sendJson(response, 403, { error: 'Origin is not allowed.' })
        return
      }
      if (!rateLimiter.allow(clientKey(request, authRoute), {
        maxAttempts: AUTH_SOCKET_RATE_LIMIT_MAX_ATTEMPTS,
      })) {
        sendJson(response, 429, { error: 'Too many attempts. Try again later.' })
        return
      }

      let authStep = 'start'
      try {
        if (authRoute === '/logout') {
          authStep = 'findSession'
          const authenticated = await getAuthenticatedSession(request, response, { mutate: true })
          if (!authenticated) return
          authStep = 'deleteSession'
          await authStorage.deleteSession(authenticated.sessionId)
          appendSetCookie(response, sessionCookie('', { isProduction, maxAge: 0 }))
          appendSetCookie(response, csrfCookie('', { isProduction, maxAge: 0 }))
          sendJson(response, 200, { ok: true })
          return
        }

        authStep = 'readRequestBody'
        const body = await readJsonObject(request)
        if (typeof body.email !== 'string' || typeof body.password !== 'string') {
          throw new RequestError(400, 'Email and password are required.')
        }

        if (authRoute === '/login' && !rateLimiter.allow(
          `${authRoute}:email:${emailRateLimitKey(body.email, rateLimitSecret)}`,
        )) {
          sendJson(response, 429, { error: 'Too many attempts. Try again later.' })
          return
        }

        if (authRoute === '/register') {
          authStep = 'createUser'
          const user = await authStorage.createUser(body.email, body.password)
          if (!user || typeof user.id !== 'string' || typeof user.email !== 'string') {
            throw new TypeError('Authentication storage returned an invalid user.')
          }
          authStep = 'createSession'
          const session = await authStorage.createSession(user.id)
          appendSetCookie(response, sessionCookie(session.sessionId, { isProduction }))
          appendSetCookie(response, csrfCookie(session.csrfToken, { isProduction }))
          sendJson(response, 201, { user: publicUser(user), csrfToken: session.csrfToken })
          return
        }

        authStep = 'findUserByEmail'
        const user = await authStorage.findUserByEmail(body.email)
        const valid = user && await authStorage.verifyPassword(body.password, user.passwordHash)
        if (!valid) {
          sendJson(response, 401, { error: 'Invalid email or password.' })
          return
        }
        authStep = 'createSession'
        const session = await authStorage.createSession(user.id)
        appendSetCookie(response, sessionCookie(session.sessionId, { isProduction }))
        appendSetCookie(response, csrfCookie(session.csrfToken, { isProduction }))
        sendJson(response, 200, { user: publicUser(user), csrfToken: session.csrfToken })
      } catch (error) {
        if (error instanceof RequestError) {
          sendJson(response, error.status, { error: error.message })
          return
        }
        if (error?.code === 'INVALID_INPUT') {
          sendJson(response, 400, { error: error.message })
          return
        }
        if (error?.code === 'EMAIL_ALREADY_EXISTS') {
          sendJson(response, 409, { error: 'An account with this email already exists.' })
          return
        }
        logger.error('CourtTrack authentication operation failed.', {
          operation: authRoute,
          ...safeOperationError(error, authStep),
        })
        if (isAuthenticationServiceUnavailableError(error)) {
          sendJson(response, 503, { error: 'Authentication service is unavailable.' })
        } else {
          sendJson(response, 500, { error: 'Internal server error.' })
        }
      }
      return
    }

    if (url.pathname === PDF_PROXY_PATH) {
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET')
        sendJson(response, 405, { error: 'Method not allowed.' })
        return
      }
      if (!pdfProxy) {
        sendJson(response, 503, { error: 'PDF proxy is not configured.' })
        return
      }
      await pdfProxy(request, response, url)
      return
    }

    if (url.pathname === CASE_SEARCH_PATH) {
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET')
        sendJson(response, 405, { error: 'Method not allowed.' })
        return
      }

      if (!rateLimiter.allow(clientKey(request, CASE_SEARCH_PATH), {
        maxAttempts: CASE_SEARCH_RATE_LIMIT_MAX_ATTEMPTS,
        windowMs: RATE_LIMIT_WINDOW_MS,
      })) {
        sendJson(response, 429, { error: 'Too many requests. Try again later.' })
        return
      }

      if (!dataNewton) {
        sendJson(response, 200, { source: 'demo' })
        return
      }

      const query = url.searchParams.get('q')?.trim() ?? ''
      if (query.length > 128) {
        sendJson(response, 400, { error: 'Search query is too long.' })
        return
      }

      const filter = isValidCaseNumber(query)
        ? { case_num: normalizeCaseNumber(query) }
        : INN_PATTERN.test(query)
          ? { participant: query }
          : null
      if (!filter) {
        sendJson(response, 400, { error: 'Введите номер дела или ИНН участника (10 или 12 цифр).' })
        return
      }

      try {
        const cases = await dataNewton.search(filter)
        sendJson(response, 200, { source: 'datanewton', cases })
      } catch (error) {
        logger.error('CourtTrack DataNewton search failed.')
        const status = error?.status === 504 ? 504 : 502
        const message = status === 504
          ? 'Поиск в DataNewton превысил время ожидания.'
          : 'Не удалось выполнить поиск в DataNewton.'
        sendJson(response, status, { error: message })
      }
      return
    }

    if (url.pathname === STUDENT_MATERIALS_PATH) {
      if (request.method !== 'GET' && request.method !== 'PUT') {
        response.setHeader('Allow', 'GET, PUT')
        sendJson(response, 405, { error: 'Method not allowed.' })
        return
      }

      const authenticated = await getAuthenticatedSession(request, response, { mutate: request.method === 'PUT' })
      if (!authenticated) return
      const storeMethod = request.method === 'GET'
        ? 'readSavedStudentDocumentIds'
        : 'writeSavedStudentDocumentIds'
      if (!store || typeof store[storeMethod] !== 'function') {
        sendJson(response, 503, { error: 'Student-material storage is not configured.' })
        return
      }

      try {
        if (request.method === 'GET') {
          const savedStudentDocumentIds = await store.readSavedStudentDocumentIds(authenticated.session.userId)
          sendJson(response, 200, { savedStudentDocumentIds })
          return
        }

        const savedStudentDocumentIds = await readRequestArray(
          request,
          'savedStudentDocumentIds',
          validateSavedStudentDocumentIds,
          'Saved student document IDs are invalid.',
        )
        const operation = writeQueue.then(
          () => store.writeSavedStudentDocumentIds(authenticated.session.userId, savedStudentDocumentIds),
        )
        writeQueue = operation.catch(() => {})
        await operation
        sendJson(response, 200, { savedStudentDocumentIds })
      } catch (error) {
        if (error instanceof RequestError) {
          sendJson(response, error.status, { error: error.message })
          return
        }

        logger.error('CourtTrack student-material storage failed.')
        sendJson(response, 503, { error: 'Student-material storage is unavailable.' })
      }
      return
    }

    if (url.pathname !== API_PATH) {
      if (staticDir && request.method === 'GET' && !url.pathname.startsWith('/api/')) {
        await serveStatic(response, url.pathname, staticDir)
        return
      }
      sendJson(response, 404, { error: 'Not found.' })
      return
    }

    if (request.method !== 'GET' && request.method !== 'PUT') {
      response.setHeader('Allow', 'GET, PUT')
      sendJson(response, 405, { error: 'Method not allowed.' })
      return
    }

    if (!store) {
      sendJson(response, 503, { error: 'Tracked-case storage is not configured.' })
      return
    }

    const authenticated = await getAuthenticatedSession(request, response, { mutate: request.method === 'PUT' })
    if (!authenticated) return

    try {
      if (request.method === 'GET') {
        const trackedCaseIds = await store.readTrackedCaseIds(authenticated.session.userId)
        sendJson(response, 200, { trackedCaseIds })
        return
      }

      const trackedCaseIds = await readRequestArray(
        request,
        'trackedCaseIds',
        validateTrackedCaseIds,
        'Tracked case IDs are invalid.',
      )
      const operation = writeQueue.then(() => store.writeTrackedCaseIds(authenticated.session.userId, trackedCaseIds))
      writeQueue = operation.catch(() => {})
      await operation
      sendJson(response, 200, { trackedCaseIds })
    } catch (error) {
      if (error instanceof RequestError) {
        sendJson(response, error.status, { error: error.message })
        return
      }

      logger.error('CourtTrack tracked-case storage failed.')
      sendJson(response, 503, { error: 'Tracked-case storage is unavailable.' })
    }
  })
}
