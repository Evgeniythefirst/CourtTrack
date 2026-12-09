import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getDocumentAccess, safeKadArbitrUrl } from './documentLinks.js'

const origin = 'http://localhost:5173'

test('document with a valid direct PDF URL keeps the PDF viewer path', () => {
  assert.deepEqual(
    getDocumentAccess({ url: '/demo-documents/example.pdf' }, 'https://kad.arbitr.ru/Kad/Card/1', origin),
    { kind: 'pdf', url: '/demo-documents/example.pdf' },
  )
})

test('document without a PDF URL falls back to the KAD case card', () => {
  assert.deepEqual(
    getDocumentAccess(
      { url: undefined },
      'https://kad.arbitr.ru/Kad/Card/1',
      origin,
    ),
    { kind: 'kad', url: 'https://kad.arbitr.ru/Kad/Card/1' },
  )
})

test('document fallback rejects non-KAD URLs', () => {
  assert.equal(safeKadArbitrUrl('https://example.com/document.pdf'), null)
  assert.equal(getDocumentAccess({}, 'https://example.com/case', origin), null)
})
