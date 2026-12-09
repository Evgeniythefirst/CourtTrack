import assert from 'node:assert/strict'
import { test } from 'node:test'
import { studentDocuments, validateSavedStudentDocumentIds } from './studentDocuments.js'

test('student catalog contains the five configured Supreme Court documents', () => {
  assert.equal(studentDocuments.length, 5)
  assert.deepEqual(studentDocuments.map((document) => document.id), [
    'vsrf-review-1-2026',
    'vsrf-review-2-2026',
    'vsrf-review-3-2026',
    'vsrf-plenum-27-2018',
    'vsrf-plenum-25-2015',
  ])
})

test('saved student document IDs are restricted to the catalog and deduplicated', () => {
  assert.deepEqual(validateSavedStudentDocumentIds([
    'vsrf-review-2-2026',
    'vsrf-plenum-27-2018',
  ]), [
    'vsrf-review-2-2026',
    'vsrf-plenum-27-2018',
  ])
  assert.throws(() => validateSavedStudentDocumentIds(['../../other-file']), TypeError)
  assert.throws(() => validateSavedStudentDocumentIds(['vsrf-review-2-2026', 'vsrf-review-2-2026']), TypeError)
})
