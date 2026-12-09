import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getServerHost, getServerPort } from './runtimeConfig.js'

test('server uses Render-compatible production defaults', () => {
  assert.equal(getServerHost({ NODE_ENV: 'production' }), '0.0.0.0')
  assert.equal(getServerPort({ PORT: '10000' }), 10000)
})

test('server preserves local development defaults and explicit host', () => {
  assert.equal(getServerHost({ NODE_ENV: 'development' }), '127.0.0.1')
  assert.equal(getServerHost({ HOST: '127.0.0.1', NODE_ENV: 'production' }), '127.0.0.1')
})

test('server rejects invalid ports', () => {
  assert.throws(() => getServerPort({ PORT: 'not-a-port' }), /PORT must be an integer/)
  assert.throws(() => getServerPort({ PORT: '70000' }), /PORT must be an integer/)
})
