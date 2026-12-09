import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getDocument, GlobalWorkerOptions, TextLayer } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { findStudentTextMatch, matchesAnyStudentSearchTerm } from '../shared/studentSearch.js'
import './PdfViewer.css'

GlobalWorkerOptions.workerSrc = workerUrl

function getPdfUrl(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value, window.location.origin)
    if (url.origin === window.location.origin) {
      if ((url.pathname.startsWith('/demo-documents/')
        || /^\/student-documents\/(?:reviews|plenums)\/[^/]+\.pdf$/iu.test(url.pathname))
        && url.pathname.toLowerCase().endsWith('.pdf')
        && !url.search
        && !url.hash) return url.href
      return null
    }

    if (url.protocol !== 'https:'
      || url.hostname !== 'kad.arbitr.ru'
      || url.port
      || url.username
      || url.password
      || url.hash) return null
    const proxyUrl = new URL('/api/documents/pdf', window.location.origin)
    proxyUrl.searchParams.set('url', url.href)
    return proxyUrl.href
  } catch {
    return null
  }
}

function describePdfLoadError(error) {
  const status = Number(error?.status)
  if (status === 403) return 'Сервер PDF отклонил запрос (403). Проверьте доступ к документу КАД.'
  if (status === 404) return 'Документ PDF не найден (404). Возможно, ссылка устарела.'
  if (status === 429) return 'Слишком много запросов к PDF (429). Повторите попытку позже.'
  if (status >= 500 && status <= 599) return `Сервер PDF временно недоступен (${status}). Повторите попытку позже.`
  return 'Не удалось открыть PDF. Документ недоступен или сервер не разрешает его чтение.'
}

function PdfCanvas({ pdf, pageNumber, scale, className, onRenderError }) {
  const canvasRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    let renderTask

    pdf.getPage(pageNumber).then((page) => {
      if (cancelled) return

      const pixelRatio = window.devicePixelRatio || 1
      const cssViewport = page.getViewport({ scale })
      const viewport = page.getViewport({ scale: scale * pixelRatio })
      const canvas = canvasRef.current
      const context = canvas?.getContext('2d')
      if (!canvas || !context) {
        onRenderError()
        return
      }

      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      canvas.style.width = `${cssViewport.width}px`
      canvas.style.height = `${cssViewport.height}px`
      renderTask = page.render({ canvasContext: context, viewport })
      return renderTask.promise
    }).catch((error) => {
      if (!cancelled && error?.name !== 'RenderingCancelledException') onRenderError()
    })

    return () => {
      cancelled = true
      renderTask?.cancel()
    }
  }, [onRenderError, pageNumber, pdf, scale])

  return <canvas className={className} ref={canvasRef} />
}

function PdfTextLayer({ pdf, pageNumber, scale, searchText, onError }) {
  const layerRef = useRef(null)

  useEffect(() => {
    if (!searchText.trim()) return undefined
    let active = true
    let textLayer

    async function renderTextLayer() {
      const page = await pdf.getPage(pageNumber)
      const viewport = page.getViewport({ scale })
      const container = layerRef.current
      if (!container) return

      container.style.width = `${viewport.width}px`
      container.style.height = `${viewport.height}px`
      container.style.setProperty('--total-scale-factor', String(viewport.scale))
      const textContent = await page.getTextContent()
      textLayer = new TextLayer({ textContentSource: textContent, container, viewport })
      await textLayer.render()
      if (!active) return

      for (const textDiv of textLayer.textDivs) {
        const text = textDiv.textContent ?? ''
        if (matchesAnyStudentSearchTerm(text, searchText)) {
          textDiv.classList.add('pdf-text-highlight')
        }
      }
    }

    void renderTextLayer().catch(() => {
      if (active && searchText.trim()) onError()
    })

    return () => {
      active = false
      textLayer?.cancel()
      layerRef.current?.replaceChildren()
    }
  }, [onError, pageNumber, pdf, scale, searchText])

  return <div aria-hidden="true" className="pdf-text-layer" ref={layerRef} />
}

function PdfPage({ pdf, pageNumber, scale, searchText, onRenderError, onHighlightError }) {
  return (
    <div className="pdf-page">
      <PdfCanvas
        className="pdf-viewer__canvas"
        onRenderError={onRenderError}
        pageNumber={pageNumber}
        pdf={pdf}
        scale={scale}
      />
      <PdfTextLayer
        onError={onHighlightError}
        pageNumber={pageNumber}
        pdf={pdf}
        scale={scale}
        searchText={searchText}
      />
    </div>
  )
}

function PdfThumbnail({ pdf, pageNumber, selected, rootRef, onSelect }) {
  const itemRef = useRef(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const item = itemRef.current
    if (!item) return undefined

    if (!('IntersectionObserver' in window)) {
      setVisible(true)
      return undefined
    }

    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true)
        observer.disconnect()
      }
    }, { root: rootRef.current, rootMargin: '180px' })
    observer.observe(item)
    return () => observer.disconnect()
  }, [pageNumber, rootRef])

  return (
    <button
      className={`pdf-thumbnail${selected ? ' is-selected' : ''}`}
      onClick={() => onSelect(pageNumber)}
      ref={itemRef}
      type="button"
      aria-label={`Перейти к странице ${pageNumber}`}
      aria-current={selected ? 'page' : undefined}
    >
      <span className="pdf-thumbnail__page">
        {visible && <PdfCanvas pdf={pdf} pageNumber={pageNumber} scale={0.16} className="pdf-thumbnail__canvas" onRenderError={() => {}} />}
      </span>
      <span className="pdf-thumbnail__number">{pageNumber}</span>
    </button>
  )
}

function PdfOutlineTree({
  items,
  expandedIds,
  selectedId,
  selectedPage,
  onToggle,
  onSelect,
  onCopy,
  canCopy,
}) {
  return items.map((item) => {
    const hasChildren = item.children?.length > 0
    const expanded = expandedIds.has(item.id)
    return (
      <div className="pdf-outline__entry" key={item.id}>
        <div className={`pdf-outline__row pdf-outline__row--level-${Math.min(item.level, 4)}`}>
          {hasChildren ? (
            <button
              aria-label={`${expanded ? 'Свернуть' : 'Раскрыть'}: ${item.title}`}
              aria-expanded={expanded}
              className="pdf-outline__toggle"
              onClick={() => onToggle(item.id)}
              type="button"
            >
              {expanded ? '⌄' : '›'}
            </button>
          ) : <span className="pdf-outline__spacer" />}
          <button
            aria-current={selectedId === item.id || (!selectedId && selectedPage === item.page) ? 'location' : undefined}
            className={`pdf-outline__select${selectedId === item.id || (!selectedId && selectedPage === item.page) ? ' is-current' : ''}`}
            onClick={() => onSelect(item)}
            type="button"
          >
            <span>{item.title}</span>
            <small>{item.page}</small>
          </button>
          {canCopy && (
            <button
              aria-label={`Скопировать ссылку: ${item.title}`}
              className="pdf-outline__copy"
              onClick={() => onCopy(item.page, item.id)}
              type="button"
            >
              ⧉
            </button>
          )}
        </div>
        {hasChildren && expanded && (
          <PdfOutlineTree
            canCopy={canCopy}
            expandedIds={expandedIds}
            items={item.children}
            onCopy={onCopy}
            onSelect={onSelect}
            onToggle={onToggle}
            selectedId={selectedId}
            selectedPage={selectedPage}
          />
        )}
      </div>
    )
  })
}

function findOutlineAncestors(items, targetId, ancestors = []) {
  for (const item of items) {
    if (item.id === targetId) return ancestors
    const found = findOutlineAncestors(item.children ?? [], targetId, [...ancestors, item])
    if (found) return found
  }
  return null
}

function getFileName(title) {
  const safeTitle = (typeof title === 'string' ? title : 'courttrack-document')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_')
    .trim()
    .slice(0, 120)
  return /\.pdf$/iu.test(safeTitle) ? safeTitle : `${safeTitle || 'courttrack-document'}.pdf`
}

export default function PdfViewer({ document, onBack }) {
  const toc = useMemo(() => (
    Array.isArray(document?.toc)
      ? document.toc.filter((item) => typeof item?.title === 'string'
        && Number.isInteger(item.page) && item.page > 0)
      : []
  ), [document?.toc])
  const [pdf, setPdf] = useState(null)
  const [pageNumber, setPageNumber] = useState(1)
  const [scale, setScale] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState(document?.initialSearch ?? '')
  const [highlightSearch, setHighlightSearch] = useState(document?.initialSearch ?? '')
  const [searchStatus, setSearchStatus] = useState('')
  const [searching, setSearching] = useState(false)
  const [sidebarView, setSidebarView] = useState(document?.toc?.length ? 'contents' : 'pages')
  const [expandedOutlineIds, setExpandedOutlineIds] = useState(
    () => new Set(toc.map((item) => item.id)),
  )
  const [selectedOutlineId, setSelectedOutlineId] = useState(document?.initialSectionId ?? '')
  const [pageHistory, setPageHistory] = useState([])
  const [copyStatus, setCopyStatus] = useState('')
  const currentPageRef = useRef(1)
  const thumbnailListRef = useRef(null)
  const pdfUrl = getPdfUrl(document?.url)
  const handleRenderError = useCallback(() => setError('Не удалось отобразить страницу PDF.'), [])
  const handleHighlightError = useCallback(() => {
    setSearchStatus('Не удалось подсветить найденный текст на странице.')
  }, [])

  useEffect(() => {
    if (!selectedOutlineId) return
    const ancestors = findOutlineAncestors(toc, selectedOutlineId)
    if (!ancestors) return
    setExpandedOutlineIds((expanded) => new Set([
      ...expanded,
      ...ancestors.map(({ id }) => id),
    ]))
  }, [selectedOutlineId, toc])

  useEffect(() => {
    let active = true
    setPdf(null)
    setLoading(true)
    setError('')
    setPageNumber(1)
    currentPageRef.current = 1
    setPageHistory([])
    setSelectedOutlineId(document?.initialSectionId ?? '')
    setCopyStatus('')
    setSearch(document?.initialSearch ?? '')
    setHighlightSearch(document?.initialSearch ?? '')
    setSidebarView(toc.length ? 'contents' : 'pages')

    if (!pdfUrl) {
      setLoading(false)
      setError('Ссылка на PDF отсутствует или имеет неподдерживаемый формат.')
      return undefined
    }

    let loadingTask
    try {
      loadingTask = getDocument({ url: pdfUrl })
    } catch {
      setLoading(false)
      setError('Не удалось открыть PDF. Проверьте ссылку и доступ к документу.')
      return undefined
    }

    loadingTask.promise.then((loadedPdf) => {
      if (!active) {
        void loadedPdf.destroy()
        return
      }
      setPdf(loadedPdf)
      const initialPage = Number.isInteger(document?.initialPage)
        && document.initialPage >= 1
        && document.initialPage <= loadedPdf.numPages
        ? document.initialPage
        : 1
      currentPageRef.current = initialPage
      setPageNumber(initialPage)
      setLoading(false)
    }).catch((error) => {
      if (active) {
        setLoading(false)
        setError(describePdfLoadError(error))
      }
    })

    return () => {
      active = false
      void loadingTask.destroy()
    }
  }, [document?.initialPage, document?.initialSearch, pdfUrl, toc.length])

  function goToPage(nextPage) {
    if (!pdf || !Number.isInteger(nextPage) || nextPage < 1 || nextPage > pdf.numPages) return
    if (nextPage !== currentPageRef.current) {
      setPageHistory((history) => [...history, currentPageRef.current].slice(-100))
      currentPageRef.current = nextPage
      setPageNumber(nextPage)
      setSelectedOutlineId('')
    }
  }

  function returnToPreviousPosition() {
    const previousPage = pageHistory.at(-1)
    if (!previousPage) return
    setPageHistory((history) => history.slice(0, -1))
    currentPageRef.current = previousPage
    setPageNumber(previousPage)
    setSelectedOutlineId('')
  }

  function toggleOutlineItem(id) {
    setExpandedOutlineIds((expanded) => {
      const next = new Set(expanded)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function selectOutlineItem(item) {
    goToPage(item.page)
    setSelectedOutlineId(item.id)
  }

  async function copyPageLink(page, sectionId = '') {
    const url = new URL(window.location.href)
    url.search = ''
    url.searchParams.set('studentDoc', document.id)
    url.searchParams.set('page', String(page))
    if (sectionId) url.searchParams.set('section', sectionId)
    try {
      await navigator.clipboard.writeText(url.href)
      setCopyStatus('Ссылка на страницу скопирована.')
    } catch {
      setCopyStatus('Не удалось скопировать ссылку. Проверьте разрешение на доступ к буферу обмена.')
    }
  }

  async function findText(event) {
    event.preventDefault()
    const needle = search.trim().toLocaleLowerCase()
    if (!pdf || !needle) return

    setSearching(true)
    setSearchStatus('')
    setHighlightSearch(needle)
    try {
      for (let offset = 0; offset < pdf.numPages; offset += 1) {
        const candidatePage = ((pageNumber - 1 + offset) % pdf.numPages) + 1
        const page = await pdf.getPage(candidatePage)
        const text = await page.getTextContent()
        const pageText = text.items
          .map((item) => typeof item.str === 'string' ? item.str : '')
          .join(' ')
          .toLocaleLowerCase()

        if (findStudentTextMatch(pageText, needle) >= 0) {
          goToPage(candidatePage)
          setSearchStatus(`Найдено на странице ${candidatePage}`)
          return
        }
      }
      setHighlightSearch('')
      setSearchStatus('Совпадений не найдено')
    } catch {
      setSearchStatus('Не удалось выполнить поиск по тексту документа')
    } finally {
      setSearching(false)
    }
  }

  async function downloadOriginal() {
    if (!pdf) return

    try {
      const data = await pdf.getData()
      const blobUrl = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }))
      const link = window.document.createElement('a')
      link.href = blobUrl
      link.download = getFileName(document?.title)
      window.document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000)
    } catch {
      setError('Не удалось подготовить оригинал документа для скачивания.')
    }
  }

  return (
    <main className="pdf-viewer" aria-label="Просмотр судебного документа">
      <header className="pdf-viewer__toolbar">
        <button className="pdf-viewer__back" onClick={onBack} type="button">
          {document?.studentLibrary ? '← В библиотеку' : '← К карточке дела'}
        </button>
        <div className="pdf-viewer__title" title={document?.title}>
          <span className="pdf-viewer__eyebrow">СУДЕБНЫЙ ДОКУМЕНТ</span>
          <h1>{document?.title || document?.type || 'Документ PDF'}</h1>
        </div>
        <button
          aria-label="Вернуться к предыдущему положению"
          disabled={!pdf || pageHistory.length === 0}
          onClick={returnToPreviousPosition}
          title="Вернуться к предыдущему положению"
          type="button"
        >
          ↶
        </button>
        <div className="pdf-viewer__page-controls" aria-label="Навигация по страницам">
          <button disabled={!pdf || pageNumber <= 1} onClick={() => goToPage(pageNumber - 1)} type="button" aria-label="Предыдущая страница">‹</button>
          <label>
            <span className="visually-hidden">Текущая страница</span>
            <input
              disabled={!pdf}
              min="1"
              max={pdf?.numPages ?? 1}
              onChange={(event) => {
                const page = Number(event.target.value)
                if (Number.isInteger(page) && page >= 1 && page <= pdf.numPages) goToPage(page)
              }}
              type="number"
              value={pageNumber}
            />
          </label>
          <span>/ {pdf?.numPages ?? '—'}</span>
          <button disabled={!pdf || pageNumber >= pdf.numPages} onClick={() => goToPage(pageNumber + 1)} type="button" aria-label="Следующая страница">›</button>
        </div>
        <form className="pdf-viewer__search" onSubmit={findText}>
          <input
            aria-label="Найти текст в документе"
            disabled={!pdf || searching}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Найти в документе"
            type="search"
            value={search}
          />
          <button disabled={!pdf || !search.trim() || searching} type="submit">{searching ? '…' : 'Найти'}</button>
        </form>
        <div className="pdf-viewer__zoom" aria-label="Масштаб">
          <button disabled={!pdf || scale <= 0.5} onClick={() => setScale((value) => Math.max(0.5, value - 0.1))} type="button" aria-label="Уменьшить">−</button>
          <span>{Math.round(scale * 100)}%</span>
          <button disabled={!pdf || scale >= 2.5} onClick={() => setScale((value) => Math.min(2.5, value + 0.1))} type="button" aria-label="Увеличить">+</button>
        </div>
        <button className="pdf-viewer__download" disabled={!pdf} onClick={downloadOriginal} type="button">Скачать PDF</button>
        {document?.studentLibrary && (
          <button
            className="pdf-viewer__copy-link"
            disabled={!pdf}
            onClick={() => copyPageLink(pageNumber, selectedOutlineId)}
            type="button"
          >
            Скопировать ссылку
          </button>
        )}
      </header>

      {(searchStatus || copyStatus) && (
        <p className="pdf-viewer__status" role="status">{[searchStatus, copyStatus].filter(Boolean).join(' ')}</p>
      )}
      <div className="pdf-viewer__body">
        {pdf && (
          <aside className="pdf-viewer__thumbnails" ref={thumbnailListRef} aria-label="Миниатюры страниц">
            {toc.length > 0 && (
              <div className="pdf-viewer__sidebar-tabs" role="tablist" aria-label="Навигация по документу">
                <button
                  aria-selected={sidebarView === 'pages'}
                  className={sidebarView === 'pages' ? 'is-active' : ''}
                  onClick={() => setSidebarView('pages')}
                  role="tab"
                  type="button"
                >
                  Страницы
                </button>
                <button
                  aria-selected={sidebarView === 'contents'}
                  className={sidebarView === 'contents' ? 'is-active' : ''}
                  onClick={() => setSidebarView('contents')}
                  role="tab"
                  type="button"
                >
                  Содержание
                </button>
              </div>
            )}
            {sidebarView === 'contents' && toc.length > 0 ? (
              <nav className="pdf-viewer__outline" aria-label="Содержание документа">
                <PdfOutlineTree
                  canCopy={Boolean(document?.studentLibrary)}
                  expandedIds={expandedOutlineIds}
                  items={toc}
                  onCopy={copyPageLink}
                  onSelect={selectOutlineItem}
                  onToggle={toggleOutlineItem}
                  selectedId={selectedOutlineId}
                  selectedPage={pageNumber}
                />
              </nav>
            ) : (
              <div className="pdf-viewer__page-thumbnails">
                {Array.from({ length: pdf.numPages }, (_, index) => {
                  const page = index + 1
                  return (
                    <PdfThumbnail
                      key={page}
                      onSelect={goToPage}
                      pageNumber={page}
                      pdf={pdf}
                      rootRef={thumbnailListRef}
                      selected={pageNumber === page}
                    />
                  )
                })}
              </div>
            )}
          </aside>
        )}
        <section className="pdf-viewer__canvas-area" aria-live="polite">
          {loading && <p className="pdf-viewer__message">Загружаем документ…</p>}
          {error && <p className="pdf-viewer__message pdf-viewer__message--error" role="alert">{error}</p>}
          {pdf && !error && (
            <PdfPage
              onHighlightError={handleHighlightError}
              onRenderError={handleRenderError}
              pageNumber={pageNumber}
              pdf={pdf}
              scale={scale}
              searchText={highlightSearch}
            />
          )}
        </section>
      </div>
    </main>
  )
}
