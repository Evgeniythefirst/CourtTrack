import { isValidCaseNumber, normalizeCaseNumber } from './trackedCases.js'

const API_URL = 'https://api.datanewton.ru/v1/arbitration/batch-cases'
const MAX_RESULTS = 20
const REQUEST_TIMEOUT_MS = 10_000
const INN_PATTERN = /^(?:\d{10}|\d{12})$/u
const ORGANIZATION_ID_PATTERN = /^(?:\d{10}|\d{12}|\d{13}|\d{15})$/u

export class DataNewtonError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.name = 'DataNewtonError'
    this.status = status
  }
}

function getCaseNumber(record) {
  if (typeof record.first_number === 'string' && record.first_number.trim()) {
    return record.first_number.trim()
  }

  if (typeof record.case_numbers === 'string' && record.case_numbers.trim()) {
    return record.case_numbers.trim()
  }

  if (Array.isArray(record.case_numbers)) {
    const firstCaseNumber = record.case_numbers.find((value) => (
      typeof value === 'string' && value.trim()
    ))
    if (firstCaseNumber) return firstCaseNumber.trim()
  }

  throw new DataNewtonError('DataNewton returned a case without a case number.')
}

function partyName(value) {
  if (typeof value === 'string') {
    const name = value.trim()
    return name && !ORGANIZATION_ID_PATTERN.test(name) ? name : null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null

  for (const candidate of [value.name, value.norm_name]) {
    if (typeof candidate === 'string') {
      const name = candidate.trim()
      if (name && !ORGANIZATION_ID_PATTERN.test(name)) return name
    }
  }
  return null
}

function normalizePartyNames(value) {
  const participants = Array.isArray(value) ? value : [value]
  return participants.map(partyName).filter(Boolean)
}

function normalizeInstances(value) {
  const instances = Array.isArray(value) ? value : [value]
  return instances
    .filter((instance) => instance && typeof instance === 'object' && !Array.isArray(instance))
    .map((instance) => {
      const normalized = {}
      if (Object.hasOwn(instance, 'instance_name')) normalized.name = instance.instance_name
      if (Object.hasOwn(instance, 'instance_num')) normalized.number = instance.instance_num
      return normalized
    })
    .filter((instance) => Object.keys(instance).length > 0)
}

function normalizeDocuments(value) {
  const documents = Array.isArray(value) ? value : [value]
  return documents
    .filter((document) => document && typeof document === 'object' && !Array.isArray(document))
    .map((document) => {
      const normalized = {}
      if (document.value !== undefined && document.value !== null && document.value !== '') {
        normalized.title = document.value
      }
      if (document.document_type !== undefined && document.document_type !== null && document.document_type !== '') {
        normalized.type = document.document_type
      }
      if (document.creation_date !== undefined && document.creation_date !== null && document.creation_date !== '') {
        normalized.creationDate = document.creation_date
      }
      if (typeof document.url === 'string' && document.url.trim()) {
        normalized.url = document.url
      }
      return normalized
    })
    .filter((document) => Object.keys(document).length > 0)
}

function getPositiveSum(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : undefined
  if (typeof value !== 'string' || !/^\d+(?:[.,]\d+)?$/u.test(value.trim())) return undefined

  const amount = Number(value.trim().replace(',', '.'))
  return Number.isFinite(amount) && amount > 0 ? value : undefined
}

function normalizeCase(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new DataNewtonError('DataNewton returned an invalid case record.')
  }

  const id = getCaseNumber(record)
  if (!isValidCaseNumber(id)) {
    throw new DataNewtonError('DataNewton returned an unsupported case number format.')
  }

  const caseItem = { id, source: 'datanewton' }
  const copyScalar = (sourceField, publicField = sourceField) => {
    const value = record[sourceField]
    if (value !== undefined && value !== null && value !== '') caseItem[publicField] = value
  }

  copyScalar('dispute', 'category')
  copyScalar('status')
  copyScalar('court')
  copyScalar('date_start')
  copyScalar('date_update')
  copyScalar('updated_at')
  copyScalar('kad_arbitr_link')

  if (Object.hasOwn(record, 'plaintiffs')) caseItem.claimantNames = normalizePartyNames(record.plaintiffs)
  if (Object.hasOwn(record, 'respondents')) caseItem.respondentNames = normalizePartyNames(record.respondents)
  if (Object.hasOwn(record, 'instances')) caseItem.courtInstances = normalizeInstances(record.instances)
  if (Object.hasOwn(record, 'documents')) caseItem.documentItems = normalizeDocuments(record.documents)
  if (Object.hasOwn(record, 'sum')) {
    const displaySum = getPositiveSum(record.sum)
    if (displaySum !== undefined) caseItem.displaySum = displaySum
  }

  const date = record.date_update ?? record.updated_at ?? record.date_start
  if (date !== undefined) caseItem.date = date

  return caseItem
}

export function normalizeDataNewtonResponse(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.data)) {
    throw new DataNewtonError('DataNewton returned an invalid response.')
  }

  return payload.data.slice(0, MAX_RESULTS).map(normalizeCase)
}

export function createDataNewtonClient(apiKey, fetchImpl = fetch) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new TypeError('A server-side DataNewton API key is required.')
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('A fetch implementation is required.')
  }

  const key = apiKey.trim()

  return {
    async search(filter) {
      if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
        throw new TypeError('A DataNewton search filter is required.')
      }

      const field = Object.hasOwn(filter, 'case_num') ? 'case_num' : 'participant'
      const value = field === 'case_num'
        ? normalizeCaseNumber(filter[field])
        : filter[field]
      const isValidValue = typeof value === 'string' && (
        field === 'case_num'
          ? isValidCaseNumber(value)
          : INN_PATTERN.test(value)
      )
      if (!isValidValue) {
        throw new TypeError('The DataNewton search filter is invalid.')
      }

      const params = new URLSearchParams({
        key,
        limit: String(MAX_RESULTS),
        offset: '0',
      })
      let response
      try {
        response = await fetchImpl(`${API_URL}?${params}`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ [field]: value, need_document: true }),
          redirect: 'error',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
      } catch (error) {
        const status = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 504 : 502
        const message = status === 504
          ? 'DataNewton request timed out.'
          : 'DataNewton service is unavailable.'
        throw new DataNewtonError(message, status)
      }

      if (!response.ok) {
        const message = response.status === 401 || response.status === 403
          ? 'DataNewton authorization failed. Check the server API-key configuration.'
          : `DataNewton request failed with status ${response.status}.`
        throw new DataNewtonError(message, 502)
      }

      let payload
      try {
        payload = await response.json()
      } catch {
        throw new DataNewtonError('DataNewton returned invalid JSON.')
      }

      return normalizeDataNewtonResponse(payload)
    },
  }
}
