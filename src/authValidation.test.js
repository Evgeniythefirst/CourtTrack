import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  getPasswordRequirements,
  isValidAuthEmail,
  isValidRegistrationPassword,
} from './authValidation.js'

test('auth email validation matches server format and length rules', () => {
  assert.equal(isValidAuthEmail('  User@example.com  '), true)
  assert.equal(isValidAuthEmail('user@example'), false)
  assert.equal(isValidAuthEmail(`a${'x'.repeat(244)}@example.com`), false)
  assert.equal(isValidAuthEmail(null), false)
})

test('registration password accepts only the server-supported boundaries', () => {
  assert.equal(isValidRegistrationPassword('a'.repeat(9)), false)
  assert.equal(isValidRegistrationPassword('a'.repeat(10)), true)
  assert.equal(isValidRegistrationPassword('a'.repeat(1024)), true)
  assert.equal(isValidRegistrationPassword('a'.repeat(1025)), false)
  assert.equal(isValidRegistrationPassword(undefined), false)
})

test('password requirement indicators update at both boundaries', () => {
  assert.deepEqual(getPasswordRequirements('a'.repeat(9)), { minLength: false, maxLength: true })
  assert.deepEqual(getPasswordRequirements('a'.repeat(10)), { minLength: true, maxLength: true })
  assert.deepEqual(getPasswordRequirements('a'.repeat(1025)), { minLength: true, maxLength: false })
})
