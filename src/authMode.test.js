import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AUTH_MODES, getAuthEndpoint } from './authMode.js'

test('auth modes map to their separate server endpoints', () => {
  assert.equal(getAuthEndpoint(AUTH_MODES.LOGIN), '/api/auth/login')
  assert.equal(getAuthEndpoint(AUTH_MODES.REGISTER), '/api/auth/register')
})
