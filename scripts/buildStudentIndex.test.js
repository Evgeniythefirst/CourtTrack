import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { searchStudentIndex } from '../shared/studentSearch.js'
import { studentDocuments } from '../shared/studentDocuments.js'
import { extractStudentPdf } from './buildStudentIndex.js'

const publicDirectory = fileURLToPath(new URL('../public/', import.meta.url))
const standardFontDataUrl = `${fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url))}/`
const expectedDocuments = {
  'vsrf-review-1-2026': { pages: 106, points: 46, sections: 15, chambers: 5, start: 1 },
  'vsrf-review-2-2026': { pages: 106, points: 52, sections: 20, chambers: 5, start: 2 },
  'vsrf-review-3-2026': { pages: 104, points: 51, sections: 16, chambers: 5, start: 1 },
  'vsrf-plenum-25-2015': { pages: 46, points: 133, sections: 8, start: 1 },
  'vsrf-plenum-27-2018': { pages: 16, points: 30, sections: 4, subpoints: 8, start: 1 },
}

function flattenToc(nodes) {
  return nodes.flatMap((node) => [node, ...flattenToc(node.children ?? [])])
}

test('all supplied PDFs provide complete searchable text and source-based outlines', async (t) => {
  for (const document of studentDocuments) {
    await t.test(document.id, async () => {
      const expected = expectedDocuments[document.id]
      const file = await readFile(join(publicDirectory, 'student-documents', document.fileName))
      assert.equal(file.subarray(0, 5).toString('ascii'), '%PDF-')

      const loadingTask = getDocument({
        data: new Uint8Array(file),
        standardFontDataUrl,
        useWorkerFetch: false,
      })
      try {
        const pdf = await loadingTask.promise
        const extracted = await extractStudentPdf(pdf, document)
        const nodes = flattenToc(extracted.toc)
        const counts = Object.fromEntries(
          ['chamber', 'section', 'point', 'subpoint'].map((kind) => [
            kind,
            nodes.filter((node) => node.kind === kind).length,
          ]),
        )
        const pageNumbers = new Set(extracted.fragments.map(({ page }) => page))
        const pointNumbers = nodes
          .filter(({ kind }) => kind === 'point')
          .map(({ number }) => Number(number))

        assert.equal(pdf.numPages, expected.pages)
        assert.equal(extracted.pageCount, expected.pages)
        assert.equal(extracted.contentStartPage, expected.start)
        assert.equal(pageNumbers.size, expected.pages)
        assert.ok(extracted.textLength > expected.pages * 100)
        assert.ok(extracted.fragments.every((fragment) => (
          fragment.documentId === document.id
          && fragment.page >= 1
          && fragment.page <= expected.pages
          && fragment.text.trim().length > 0
        )))
        assert.equal(counts.point, expected.points)
        assert.equal(counts.section, expected.sections)
        if (expected.chambers) assert.equal(counts.chamber, expected.chambers)
        if (expected.subpoints) assert.equal(counts.subpoint, expected.subpoints)
        assert.deepEqual(pointNumbers, Array.from({ length: expected.points }, (_, index) => index + 1))

        const searchResults = searchStudentIndex('судами', [{
          ...document,
          localAvailable: true,
        }], {
          [document.id]: { fragments: extracted.fragments },
        })
        assert.ok(searchResults.length > 0)
        assert.ok(searchResults.every((result) => (
          result.page >= 1
          && result.page <= expected.pages
          && result.text.length > 0
        )))

        if (document.id === 'vsrf-review-2-2026') {
          assert.ok(extracted.fragments.some((fragment) => (
            fragment.page === 1 && /ПОСТАНОВЛЕНИЕ\s+ПРЕЗИДИУМА/u.test(fragment.text)
          )))
          assert.ok(flattenToc(extracted.toc).some((node) => node.kind === 'point' && node.page === 2))
          assert.ok(nodes.some((node) => (
            node.kind === 'chamber'
            && node.page === 26
            && node.title === 'СУДЕБНАЯ КОЛЛЕГИЯ ПО ЭКОНОМИЧЕСКИМ СПОРАМ'
          )))
        }
        if (document.id === 'vsrf-review-3-2026') {
          assert.ok(nodes.some((node) => (
            node.kind === 'section'
            && node.page === 40
            && node.title === 'Споры, связанные с применением законодательства о рекламе'
          )))
          assert.ok(nodes.some((node) => (
            node.kind === 'point'
            && node.number === '16'
            && node.page === 40
            && node.title.includes('отсутствии доказательств')
          )))
        }
        if (document.id === 'vsrf-plenum-25-2015') {
          assert.ok(nodes.some((node) => node.title === 'Основные положения' && node.page === 1))
        }
        if (document.id === 'vsrf-plenum-27-2018') {
          assert.ok(nodes.some((node) => (
            node.kind === 'section'
            && node.title === 'Общие положения об оспаривании крупных сделок и сделок с заинтересованностью'
          )))
        }
      } finally {
        await loadingTask.destroy()
      }
    })
  }
})
