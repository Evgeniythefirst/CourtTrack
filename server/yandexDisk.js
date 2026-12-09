import { validateTrackedCaseIds } from './trackedCases.js'
import { validateSavedStudentDocumentIds } from './studentMaterials.js'

const API_URL = 'https://cloud-api.yandex.net/v1/disk'
const TRACKED_CASES_PATH = 'app:/tracked-cases.json'
const MAX_FILE_SIZE = 16 * 1024

export { validateTrackedCaseIds } from './trackedCases.js'

export class YandexDiskError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.name = 'YandexDiskError'
    this.status = status
  }
}

function assertHttpsUrl(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new YandexDiskError('Yandex Disk returned an invalid file URL.')
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new YandexDiskError('Yandex Disk returned an invalid file URL.')
  }
  return url.href
}

async function readLimitedText(response) {
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > MAX_FILE_SIZE) {
    throw new YandexDiskError('The tracked-cases file exceeds the allowed size.')
  }

  if (!response.body) {
    throw new YandexDiskError('Yandex Disk returned an empty file response.')
  }

  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    const buffer = Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_FILE_SIZE) {
      throw new YandexDiskError('The tracked-cases file exceeds the allowed size.')
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function parseDocument(text) {
  let document
  try {
    document = JSON.parse(text)
  } catch {
    throw new YandexDiskError('The tracked-cases file contains invalid JSON.')
  }

  if (!document || document.version !== 1) {
    throw new YandexDiskError('The tracked-cases file has an unsupported format.')
  }
  try {
    return {
      version: 1,
      trackedCaseIds: validateTrackedCaseIds(document.trackedCaseIds),
      savedStudentDocumentIds: validateSavedStudentDocumentIds(
        document.savedStudentDocumentIds === undefined ? [] : document.savedStudentDocumentIds,
      ),
    }
  } catch {
    throw new YandexDiskError('The storage file contains invalid tracked or saved document IDs.')
  }
}

function providerError(response) {
  if (response.status === 401 || response.status === 403) {
    return new YandexDiskError('Yandex Disk denied access. Check the app-folder OAuth scope.')
  }
  return new YandexDiskError(`Yandex Disk request failed with status ${response.status}.`)
}

export function createYandexDiskStore(token, fetchImpl = fetch) {
  if (typeof token !== 'string' || !token.trim()) {
    throw new TypeError('A server-side Yandex Disk OAuth token is required.')
  }
  const authorization = `OAuth ${token.trim()}`

  async function getFileHref(operation) {
    const params = new URLSearchParams({ path: TRACKED_CASES_PATH })
    if (operation === 'upload') params.set('overwrite', 'true')

    const response = await fetchImpl(`${API_URL}/resources/${operation}?${params}`, {
      headers: { Authorization: authorization },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) {
      if (operation === 'download' && response.status === 404) return null
      throw providerError(response)
    }

    const payload = await response.json()
    if (!payload || typeof payload.href !== 'string') {
      throw new YandexDiskError('Yandex Disk returned an invalid file URL.')
    }
    return assertHttpsUrl(payload.href)
  }

  async function readDocument() {
    const href = await getFileHref('download')
    if (!href) return null

    const response = await fetchImpl(href, {
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw providerError(response)
    return parseDocument(await readLimitedText(response))
  }

  async function writeDocument(document) {
    const href = await getFileHref('upload')
    const response = await fetchImpl(href, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(document),
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw providerError(response)
  }

  return {
    async readTrackedCaseIds() {
      const document = await readDocument()
      if (document) return document.trackedCaseIds
      await writeDocument({ version: 1, trackedCaseIds: [] })
      return []
    },

    async writeTrackedCaseIds(ids) {
      const trackedCaseIds = validateTrackedCaseIds(ids)
      const current = await readDocument() ?? { version: 1, trackedCaseIds: [] }
      await writeDocument({ ...current, trackedCaseIds })
    },

    async readSavedStudentDocumentIds() {
      const document = await readDocument()
      if (document) return document.savedStudentDocumentIds
      await writeDocument({ version: 1, trackedCaseIds: [] })
      return []
    },

    async writeSavedStudentDocumentIds(ids) {
      const savedStudentDocumentIds = validateSavedStudentDocumentIds(ids)
      const current = await readDocument() ?? { version: 1, trackedCaseIds: [] }
      await writeDocument({ ...current, savedStudentDocumentIds })
    },
  }
}
