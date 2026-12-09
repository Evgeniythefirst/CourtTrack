import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import {
  isValidCaseNumber,
  normalizeCaseNumber,
  validateTrackedCaseIds,
} from './trackedCases.js'
import { validateSavedStudentDocumentIds } from './studentMaterials.js'

const API_PATH = '/api/tracked-cases'
const CASE_SEARCH_PATH = '/api/cases/search'
const PDF_PROXY_PATH = '/api/documents/pdf'
const STUDENT_MATERIALS_PATH = '/api/student-materials'
const MAX_REQUEST_SIZE = 16 * 1024
const INN_PATTERN = /^(?:\d{10}|\d{12})$/u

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

export function createAppServer({ store, dataNewton, pdfProxy, staticDir, logger = console }) {
  let writeQueue = Promise.resolve()

  return createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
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

      const storeMethod = request.method === 'GET'
        ? 'readSavedStudentDocumentIds'
        : 'writeSavedStudentDocumentIds'
      if (!store || typeof store[storeMethod] !== 'function') {
        sendJson(response, 503, { error: 'Student-material storage is not configured.' })
        return
      }

      try {
        if (request.method === 'GET') {
          const savedStudentDocumentIds = await store.readSavedStudentDocumentIds()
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
          () => store.writeSavedStudentDocumentIds(savedStudentDocumentIds),
        )
        writeQueue = operation.catch(() => {})
        await operation
        sendJson(response, 200, { savedStudentDocumentIds })
      } catch (error) {
        if (error instanceof RequestError) {
          sendJson(response, error.status, { error: error.message })
          return
        }

        logger.error('CourtTrack student-material storage failed.', error.message)
        sendJson(response, 502, { error: 'Не удалось сохранить материалы студенческой библиотеки.' })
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

    try {
      if (request.method === 'GET') {
        const trackedCaseIds = await store.readTrackedCaseIds()
        sendJson(response, 200, { trackedCaseIds })
        return
      }

      const trackedCaseIds = await readRequestArray(
        request,
        'trackedCaseIds',
        validateTrackedCaseIds,
        'Tracked case IDs are invalid.',
      )
      const operation = writeQueue.then(() => store.writeTrackedCaseIds(trackedCaseIds))
      writeQueue = operation.catch(() => {})
      await operation
      sendJson(response, 200, { trackedCaseIds })
    } catch (error) {
      if (error instanceof RequestError) {
        sendJson(response, error.status, { error: error.message })
        return
      }

      logger.error('CourtTrack tracked-case storage failed.', error.message)
      sendJson(response, 502, { error: 'Не удалось синхронизировать список отслеживаемых дел.' })
    }
  })
}
