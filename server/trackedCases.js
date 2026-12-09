const MAX_TRACKED_CASES = 100
const CASE_ID_PATTERN = /^[АA]\d{2}-\d+\/\d{4}$/u

export function isValidCaseNumber(value) {
  return typeof value === 'string' && CASE_ID_PATTERN.test(value)
}

export function validateTrackedCaseIds(value) {
  if (!Array.isArray(value) || value.length > MAX_TRACKED_CASES) {
    throw new TypeError('Expected an array of tracked case IDs.')
  }

  const ids = new Set()
  for (const id of value) {
    if (!isValidCaseNumber(id) || ids.has(id)) {
      throw new TypeError('Tracked case IDs are invalid.')
    }
    ids.add(id)
  }

  return [...ids]
}
