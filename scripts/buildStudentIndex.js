import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join, sep } from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { studentDocuments } from '../shared/studentDocuments.js'

const publicDirectory = fileURLToPath(new URL('../public/', import.meta.url))
const documentsDirectory = join(publicDirectory, 'student-documents')
const outputPath = join(documentsDirectory, 'search-index.json')
const standardFontDataUrl = `${fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url))}${sep}`
const chamberPattern = /^СУДЕБНАЯ КОЛЛЕГИЯ(?:\s|$)/iu
const reviewSectionPattern = /^(?:Споры(?:\s|,)|Процессуальные вопросы(?:\s|$)|Вопросы квалификации(?:\s|$))/iu
const numberedPointPattern = /^(\d{1,3})\.\s+(.{2,})$/u
const numberedSubpointPattern = /^(\d{1,2})\)\s+(.{2,})$/u

function cleanText(value) {
  return value
    .replace(/\s+/gu, ' ')
    .replace(/\s+([,.;:!?])/gu, '$1')
    .replace(/\(\s+/gu, '(')
    .replace(/\s+\)/gu, ')')
    .trim()
}

function joinTextItems(items) {
  return items.reduce((text, item, index) => {
    if (index === 0) return item.str

    const previous = items[index - 1]
    const previousEnd = (previous.transform?.[4] ?? 0) + (previous.width ?? 0)
    const gap = (item.transform?.[4] ?? previousEnd) - previousEnd
    return `${text}${gap <= 1 ? '' : ' '}${item.str}`
  }, '')
}

function buildTextLines(items) {
  const rows = new Map()
  for (const item of items) {
    if (typeof item.str !== 'string' || !item.str.trim()) continue
    const y = Math.round((item.transform?.[5] ?? 0) * 10) / 10
    let row = rows.get(y)
    if (!row) {
      row = []
      rows.set(y, row)
    }
    row.push(item)
  }

  return [...rows.entries()]
    .sort(([left], [right]) => right - left)
    .map(([y, rowItems]) => {
      const sortedItems = rowItems.sort((left, right) => (
        (left.transform?.[4] ?? 0) - (right.transform?.[4] ?? 0)
      ))
      return {
        y,
        text: cleanText(joinTextItems(sortedItems)),
        fontNames: [...new Set(sortedItems.map((item) => item.fontName).filter(Boolean))],
        left: Math.min(...sortedItems.map((item) => item.transform?.[4] ?? 0)),
      }
    })
    .filter((line) => line.text)
}

function collectDocumentFonts(pages) {
  const counts = new Map()
  for (const page of pages) {
    for (const item of page.items) {
      if (item.fontName) counts.set(item.fontName, (counts.get(item.fontName) ?? 0) + 1)
    }
  }
  const bodyFont = [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0]
  return { counts, bodyFont, total: [...counts.values()].reduce((sum, count) => sum + count, 0) }
}

function hasNonBodyFont(line, bodyFont) {
  return line.fontNames.some((fontName) => fontName !== bodyFont)
}

function isRareStyledLine(line, fonts) {
  return line.fontNames.some((fontName) => (
    fontName !== fonts.bodyFont
    && (fonts.counts.get(fontName) ?? 0) <= Math.max(12, fonts.total * 0.005)
  ))
}

function isCoverText(line) {
  const text = line.text.toLocaleLowerCase('ru')
  const coverPrefixes = [
    'утвержден',
    'постановление',
    'президиума',
    'пленума',
    'верховного суда',
    'российской федерации',
    'г. москва',
    'о применении судами',
    'об оспаривании крупных сделок',
    'в совершении которых имеется заинтересованность',
    'раздела i части первой гражданского кодекса',
  ]
  return coverPrefixes.some((prefix) => text.startsWith(prefix))
    || /^№\s*\d+/u.test(text)
}

function isSectionLine(line, document, fonts) {
  if (!hasNonBodyFont(line, fonts.bodyFont) || numberedPointPattern.test(line.text)) return false

  if (document.category === 'overview') {
    return chamberPattern.test(line.text) || reviewSectionPattern.test(line.text)
  }

  return line.text.length <= 160
    && isRareStyledLine(line, fonts)
    && !isCoverText(line)
    && /^\p{Lu}/u.test(line.text)
    && !/^(?:\d+|Определение №|Постановление №)/iu.test(line.text)
    && !/[.!?]$/u.test(line.text)
}

function isPointLine(line, contentStartPage) {
  return line.page >= contentStartPage && numberedPointPattern.test(line.text)
}

function getContentStartPage(pages, document) {
  if (document.category !== 'overview') return 1
  const number = document.id.match(/review-(\d)-/u)?.[1]
  if (!number) return 1
  const titlePattern = new RegExp(`№\\s*${number}\\s*\\(2026\\)`, 'u')
  return pages.find((page) => (
    page.lines.some((line) => line.text === 'ОБЗОР СУДЕБНОЙ ПРАКТИКИ')
    && page.lines.some((line) => titlePattern.test(line.text))
  ))?.page ?? 1
}

function mergeHeadingLines(pageLines, startIndex, canContinue) {
  const merged = [pageLines[startIndex].text]
  let endIndex = startIndex
  for (let index = startIndex + 1; index < pageLines.length; index += 1) {
    const line = pageLines[index]
    if (!canContinue(line)) break
    merged.push(line.text)
    endIndex = index
    if (merged.join(' ').length >= 240) break
  }
  return { title: cleanText(merged.join(' ')), endIndex }
}

function makeTocNode(documentId, kind, number, page, title, ordinal) {
  const part = number ? `p${number}-page${page}` : `section${ordinal}`
  return {
    id: `${documentId}-${kind}-${part}`,
    kind,
    level: kind === 'chamber' ? 1 : kind === 'section' ? (documentId.startsWith('vsrf-review-') ? 2 : 1) : kind === 'point' ? (documentId.startsWith('vsrf-review-') ? 3 : 2) : 3,
    ...(number ? { number } : {}),
    title,
    page,
    children: [],
  }
}

function addNode(nodes, node) {
  nodes.push(node)
}

function flattenToc(nodes, ancestors = []) {
  return nodes.flatMap((node) => [
    { ...node, sectionPath: [...ancestors, node.title] },
    ...flattenToc(node.children, [...ancestors, node.title]),
  ])
}

function extractDocumentStructure(pages, document, fonts, contentStartPage) {
  const toc = []
  const eventsByPage = new Map()
  let sectionPath = []
  let currentPoint = null
  let currentSubpoint = null
  let sectionOrdinal = 0

  function addSection(node, kind) {
    if (kind === 'chamber') {
      addNode(toc, node)
      sectionPath = [node]
    } else if (document.category === 'overview' && sectionPath[0]?.kind === 'chamber') {
      addNode(sectionPath[0].children, node)
      sectionPath = [sectionPath[0], node]
    } else {
      addNode(toc, node)
      sectionPath = [node]
    }
    currentPoint = null
    currentSubpoint = null
  }

  function addPoint(node) {
    const parent = sectionPath.at(-1)
    addNode(parent ? parent.children : toc, node)
    currentPoint = node
    currentSubpoint = null
  }

  function addSubpoint(node) {
    addNode(currentPoint.children, node)
    currentSubpoint = node
  }

  function addEvent(pageNumber, lineIndex, event) {
    const events = eventsByPage.get(pageNumber) ?? new Map()
    events.set(lineIndex, event)
    eventsByPage.set(pageNumber, events)
  }

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const page = pages[pageIndex]
    const lines = page.lines
    const consumed = new Set()
    for (let index = 0; index < lines.length; index += 1) {
      if (consumed.has(index)) continue
      const line = lines[index]

      if (isSectionLine(line, document, fonts)) {
        const isChamber = chamberPattern.test(line.text)
        const merged = mergeHeadingLines(lines, index, (candidate) => {
          if (!hasNonBodyFont(candidate, fonts.bodyFont)
            || numberedPointPattern.test(candidate.text)
            || isSectionLine(candidate, document, fonts)) return false
          return isChamber
            ? /^ПО(?:\s|$)/iu.test(candidate.text)
            : document.category === 'overview'
              || (isRareStyledLine(candidate, fonts) && Math.abs(line.y - candidate.y) <= 24)
        })
        let title = merged.title
        if (isChamber && !/^СУДЕБНАЯ КОЛЛЕГИЯ\s+ПО(?:\s|$)/iu.test(title)) {
          const nextPage = pages[pageIndex + 1]
          const continuation = nextPage?.lines.slice(0, 4).find((candidate) => (
            /^ПО(?:\s|$)/iu.test(candidate.text)
            && hasNonBodyFont(candidate, fonts.bodyFont)
          ))
          if (continuation) title = cleanText(`${title} ${continuation.text}`)
        }
        const node = makeTocNode(
          document.id,
          isChamber ? 'chamber' : 'section',
          null,
          page.page,
          title,
          ++sectionOrdinal,
        )
        addSection(node, node.kind)
        addEvent(page.page, index, { node, endIndex: merged.endIndex })
        for (let consumedIndex = index + 1; consumedIndex <= merged.endIndex; consumedIndex += 1) {
          consumed.add(consumedIndex)
        }
        index = merged.endIndex
        continue
      }

      if (isPointLine(line, contentStartPage)) {
        const match = line.text.match(numberedPointPattern)
        const isReview = document.category === 'overview'
        const merged = mergeHeadingLines(lines, index, (candidate) => (
          isReview
          && hasNonBodyFont(candidate, fonts.bodyFont)
          && !numberedPointPattern.test(candidate.text)
          && !numberedSubpointPattern.test(candidate.text)
          && !isSectionLine(candidate, document, fonts)
          && !/^Определение №/iu.test(candidate.text)
        ))
        const node = makeTocNode(
          document.id,
          'point',
          match[1],
          page.page,
          merged.title,
          ++sectionOrdinal,
        )
        addPoint(node)
        addEvent(page.page, index, { node, endIndex: merged.endIndex })
        for (let consumedIndex = index + 1; consumedIndex <= merged.endIndex; consumedIndex += 1) {
          consumed.add(consumedIndex)
        }
        index = merged.endIndex
        continue
      }

      const subpointMatch = line.text.match(numberedSubpointPattern)
      if (document.category === 'plenum'
        && currentPoint
        && subpointMatch) {
        const node = makeTocNode(document.id, 'subpoint', subpointMatch[1], page.page, line.text, ++sectionOrdinal)
        addSubpoint(node)
        addEvent(page.page, index, { node, endIndex: index })
      }
    }
  }

  const fragments = []
  let activeSectionPath = []
  let activePoint = null
  let activeSubpoint = null

  for (const page of pages) {
    const events = eventsByPage.get(page.page) ?? new Map()
    let fragment = null
    let fragmentOrdinal = 0

    function ensureFragment() {
      if (!fragment) {
        fragment = {
          id: `${document.id}-page-${page.page}-fragment-${++fragmentOrdinal}`,
          documentId: document.id,
          page: page.page,
          sectionId: activeSectionPath.at(-1)?.id ?? null,
          sectionTitle: activeSectionPath.at(-1)?.title ?? null,
          sectionPath: activeSectionPath.map((node) => node.title),
          paragraphId: activeSubpoint?.id ?? activePoint?.id ?? null,
          paragraphTitle: activeSubpoint?.title ?? activePoint?.title ?? null,
          text: '',
        }
      }
      return fragment
    }

    function flushFragment() {
      if (fragment?.text.trim()) fragments.push({ ...fragment, text: fragment.text.trim() })
      fragment = null
    }

    for (let index = 0; index < page.lines.length; index += 1) {
      const event = events.get(index)
      if (event) {
        flushFragment()
        if (event.node.kind === 'chamber') {
          activeSectionPath = [event.node]
          activePoint = null
          activeSubpoint = null
        } else if (event.node.kind === 'section') {
          activeSectionPath = document.category === 'overview'
            && activeSectionPath[0]?.kind === 'chamber'
            ? [activeSectionPath[0], event.node]
            : [event.node]
          activePoint = null
          activeSubpoint = null
        } else if (event.node.kind === 'point') {
          activePoint = event.node
          activeSubpoint = null
        } else if (event.node.kind === 'subpoint') {
          activeSubpoint = event.node
        }
      }

      const activeFragment = ensureFragment()
      activeFragment.text += `${activeFragment.text ? '\n' : ''}${page.lines[index].text}`
    }
    flushFragment()
  }

  return { toc, fragments, flatToc: flattenToc(toc) }
}

export async function extractStudentPdf(pdf, document) {
  const pages = []
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber)
    const content = await page.getTextContent()
    pages.push({
      page: pageNumber,
      items: content.items,
      lines: buildTextLines(content.items).map((line) => ({ ...line, page: pageNumber })),
    })
  }

  const fonts = collectDocumentFonts(pages)
  const contentStartPage = getContentStartPage(pages, document)
  const structure = extractDocumentStructure(pages, document, fonts, contentStartPage)
  const orderedText = pages.flatMap((page) => page.lines.map((line) => line.text)).join('\n')
  const nonEmptyPages = new Set(
    structure.fragments.filter((fragment) => fragment.text.trim()).map((fragment) => fragment.page),
  )

  if (nonEmptyPages.size !== pdf.numPages) {
    throw new Error(`${document.fileName}: text extraction returned content for ${nonEmptyPages.size} of ${pdf.numPages} pages.`)
  }
  if (orderedText.length < pdf.numPages * 40) {
    throw new Error(`${document.fileName}: extracted text is unexpectedly short.`)
  }

  return {
    pageCount: pdf.numPages,
    contentStartPage,
    toc: structure.toc,
    fragments: structure.fragments,
    textLength: orderedText.length,
  }
}

async function buildStudentIndex() {
  await mkdir(documentsDirectory, { recursive: true })
  const documents = []

  for (const document of studentDocuments) {
    const filePath = join(documentsDirectory, document.fileName)
    const file = await readFile(filePath).catch((error) => {
      if (error.code === 'ENOENT') {
        throw new Error(`Required student PDF is missing: ${document.fileName}`)
      }
      throw error
    })

    if (file.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error(`Student document is not a PDF: ${document.fileName}`)
    }

    const loadingTask = getDocument({
      data: new Uint8Array(file),
      standardFontDataUrl,
      useWorkerFetch: false,
    })
    try {
      const pdf = await loadingTask.promise
      const extracted = await extractStudentPdf(pdf, document)
      documents.push({ id: document.id, available: true, ...extracted })
      console.info(
        `${document.id}: ${extracted.pageCount} pages, `
        + `${flattenToc(extracted.toc).length} outline entries, `
        + `${extracted.textLength} extracted characters.`,
      )
    } finally {
      await loadingTask.destroy()
    }
  }

  await writeFile(outputPath, `${JSON.stringify({ version: 2, documents }, null, 2)}\n`, 'utf8')
  console.info(`Student library index written for ${documents.length} verified PDFs.`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await buildStudentIndex()
}
