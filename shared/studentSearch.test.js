import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  findStudentTextMatch,
  searchStudentIndex,
  stemRussianWord,
} from './studentSearch.js'

test('full-text search matches phrases and terms without case sensitivity', () => {
  assert.equal(findStudentTextMatch('Оспаривание КРУПНОЙ сделки', 'крупной сделки'), 12)
  assert.equal(findStudentTextMatch('Судебная практика по сделкам', 'практика по'), 9)
  assert.equal(findStudentTextMatch('Судебная практика', 'несуществующий запрос'), -1)
})

test('full-text search matches common Russian word forms', () => {
  assert.equal(stemRussianWord('судом'), stemRussianWord('суды'))
  assert.equal(stemRussianWord('требование'), stemRussianWord('требования'))
  assert.ok(findStudentTextMatch('Суды рассмотрели требования участников', 'судом требование участник') >= 0)
})

test('student search indexes only locally available documents and returns page numbers', () => {
  const documents = [
    { id: 'local-doc', localAvailable: true },
    { id: 'remote-doc', localAvailable: false },
  ]
  const index = {
    'local-doc': { pages: [{ page: 4, text: 'Текст документа о крупной сделке.' }] },
    'remote-doc': { pages: [{ page: 1, text: 'Текст недоступной копии.' }] },
  }

  assert.deepEqual(searchStudentIndex('крупной сделке', documents, index).map(({ page }) => page), [4])
  assert.deepEqual(searchStudentIndex('недоступной копии', documents, index), [])
})

test('student search returns extracted section and paragraph metadata', () => {
  const document = { id: 'real-doc', localAvailable: true }
  const results = searchStudentIndex('сделки', [document], {
    'real-doc': {
      fragments: [{
        id: 'real-doc-p12-f1',
        page: 12,
        text: 'Положения о крупных сделках и заинтересованности.',
        sectionId: 'real-doc-section-1',
        sectionTitle: 'Крупные сделки',
        sectionPath: ['Общие положения', 'Крупные сделки'],
        paragraphId: 'real-doc-point-9',
        paragraphTitle: '9. Для квалификации сделки как крупной.',
      }],
    },
  })

  assert.deepEqual(results.map(({ page, sectionTitle, paragraphId }) => ({
    page,
    sectionTitle,
    paragraphId,
  })), [{
    page: 12,
    sectionTitle: 'Крупные сделки',
    paragraphId: 'real-doc-point-9',
  }])
})
