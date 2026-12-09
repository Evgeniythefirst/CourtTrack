import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isValidCaseNumber, normalizeCaseNumber } from './trackedCases.js'

test('case number validation accepts Cyrillic and Latin A', () => {
  assert.equal(isValidCaseNumber('А40-12345/2024'), true)
  assert.equal(isValidCaseNumber('A43-19656/2015'), true)
})

test('case number normalization uses Latin A for provider requests', () => {
  assert.equal(normalizeCaseNumber(' А40-1000/2024 '), 'A40-1000/2024')
})

test('case number validation rejects malformed values', () => {
  for (const value of [
    'А4-12345/2024',
    'А40-12345/24',
    'А40-12345-2024',
    'Б40-12345/2024',
    'А40-12345/2024/1',
  ]) {
    assert.equal(isValidCaseNumber(value), false, value)
  }
})
