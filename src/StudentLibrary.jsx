import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { studentCategories, studentDocuments } from '../shared/studentDocuments.js'
import {
  getStudentTextMatchDetails,
  normalizeStudentText,
  searchStudentIndex,
} from '../shared/studentSearch.js'
import './StudentLibrary.css'

function MatchSnippet({ text, query }) {
  const match = getStudentTextMatchDetails(text, query)
  if (!match) return <span>{text.slice(0, 180)}</span>
  const start = Math.max(0, match.index - 65)
  const end = Math.min(text.length, match.index + match.length + 100)

  return (
    <span>
      {start > 0 && '…'}
      {text.slice(start, match.index)}
      <mark>{text.slice(match.index, match.index + match.length)}</mark>
      {text.slice(match.index + match.length, end)}
      {end < text.length && '…'}
    </span>
  )
}

function BookmarkIcon({ saved }) {
  return (
    <svg aria-hidden="true" fill={saved ? 'currentColor' : 'none'} height="17" viewBox="0 0 24 24" width="17">
      <path d="M6.5 4.5h11v16l-5.5-3.8-5.5 3.8z" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.7" />
    </svg>
  )
}

function DocumentCard({ document, saved, saveDisabled, onToggleSaved, onOpen }) {
  return (
    <article className="student-document-card">
      <div className="student-document-card__topline">
        <span className="student-document-card__type">{document.type}</span>
        <button
          aria-label={saved ? `Убрать из моих материалов: ${document.title}` : `Сохранить: ${document.title}`}
          aria-pressed={saved}
          className={`student-bookmark${saved ? ' is-saved' : ''}`}
          disabled={saveDisabled}
          onClick={() => onToggleSaved(document.id)}
          title={saved ? 'Убрать из моих материалов' : 'Сохранить в мои материалы'}
          type="button"
        >
          <BookmarkIcon saved={saved} />
        </button>
      </div>
      <h2>{document.title}</h2>
      <div className="student-document-card__date">{document.date}</div>
      <p>{document.description}</p>
      <div className="student-document-card__actions">
        {document.localAvailable ? (
          <button className="student-open-document" onClick={() => onOpen(document, 1, '')} type="button">
            Открыть PDF
          </button>
        ) : (
          <span className="student-document-unavailable">Локальная копия пока недоступна</span>
        )}
        <a href={document.officialUrl} rel="noreferrer" target="_blank">Источник ВС РФ</a>
      </div>
    </article>
  )
}

export default function StudentLibrary({ csrfToken, isAuthenticated, onRequireAuth, onOpenDocument }) {
  const [activeCategory, setActiveCategory] = useState('overview')
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [indexData, setIndexData] = useState({})
  const [indexLoading, setIndexLoading] = useState(true)
  const [indexError, setIndexError] = useState('')
  const [savedIds, setSavedIds] = useState([])
  const [storageLoading, setStorageLoading] = useState(true)
  const [storageError, setStorageError] = useState('')
  const [savingId, setSavingId] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const onOpenDocumentRef = useRef(onOpenDocument)

  useEffect(() => {
    onOpenDocumentRef.current = onOpenDocument
  }, [onOpenDocument])

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    async function loadIndex() {
      try {
        const response = await fetch('/student-documents/search-index.json', {
          signal: controller.signal,
          cache: 'no-cache',
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const result = await response.json()
        if (![1, 2].includes(result?.version) || !Array.isArray(result.documents)) {
          throw new Error('Сервер вернул некорректный индекс PDF.')
        }

        const entries = new Map(
          result.documents
            .filter((entry) => entry && typeof entry.id === 'string')
            .map((entry) => [entry.id, entry]),
        )
        if (active) {
          const index = Object.fromEntries(entries)
          setIndexData(index)
          setIndexError('')
          const parameters = new URLSearchParams(window.location.search)
          const linkedDocument = studentDocuments.find((document) => (
            document.id === parameters.get('studentDoc')
          ))
          const linkedIndex = linkedDocument ? index[linkedDocument.id] : null
          if (linkedDocument && linkedIndex?.available === true) {
            const requestedPage = Number(parameters.get('page'))
            onOpenDocumentRef.current({
              ...linkedDocument,
              localAvailable: true,
              toc: linkedIndex.toc,
              url: `/student-documents/${linkedDocument.fileName}`,
              studentLibrary: true,
              initialPage: Number.isInteger(requestedPage)
                && requestedPage >= 1
                && requestedPage <= linkedIndex.pageCount
                ? requestedPage
                : 1,
              initialSectionId: parameters.get('section') || '',
            })
          }
        }
      } catch (error) {
        if (!active || controller.signal.aborted) return
        setIndexError(`Не удалось загрузить локальный индекс PDF: ${error.message}`)
      } finally {
        if (active) setIndexLoading(false)
      }
    }

    async function loadSavedIds() {
      if (!isAuthenticated) {
        setSavedIds([])
        setStorageError('Войдите, чтобы сохранять документы в «Мои материалы».')
        setStorageLoading(false)
        return
      }

      try {
        const response = await fetch('/api/student-materials', { signal: controller.signal })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`)
        if (!Array.isArray(result.savedStudentDocumentIds)
          || result.savedStudentDocumentIds.some((id) => !studentDocuments.some((document) => document.id === id))) {
          throw new Error('Сервер вернул некорректный список сохранённых материалов.')
        }
        if (active) {
          setSavedIds(result.savedStudentDocumentIds)
          setStorageError('')
        }
      } catch (error) {
        if (!active || controller.signal.aborted) return
        setStorageError(`Не удалось загрузить «Мои материалы»: ${error.message}`)
      } finally {
        if (active) setStorageLoading(false)
      }
    }

    void loadIndex()
    void loadSavedIds()
    return () => {
      active = false
      controller.abort()
    }
  }, [isAuthenticated])

  const documents = useMemo(() => studentDocuments.map((document) => ({
    ...document,
    localAvailable: indexData[document.id]?.available === true,
    toc: Array.isArray(indexData[document.id]?.toc) ? indexData[document.id].toc : [],
  })), [indexData])

  const searchResults = useMemo(() => {
    if (!deferredQuery.trim()) return []
    const textResults = searchStudentIndex(deferredQuery, documents, indexData)
    const matchedIds = new Set(textResults.map((result) => result.document.id))
    const terms = normalizeStudentText(deferredQuery).split(' ').filter(Boolean)
    const catalogResults = documents
      .filter((document) => !matchedIds.has(document.id))
      .filter((document) => {
        const catalogText = normalizeStudentText(
          `${document.title} ${document.type} ${document.description} ${document.date}`,
        )
        return terms.every((term) => catalogText.includes(term))
      })
      .map((document) => ({
        document,
        page: null,
        text: document.description,
        sectionPath: [],
        paragraphId: null,
        metadataMatch: true,
      }))
    return [...textResults, ...catalogResults]
  }, [deferredQuery, documents, indexData])

  const visibleDocuments = activeCategory === 'saved'
    ? documents.filter((document) => savedIds.includes(document.id))
    : documents.filter((document) => document.category === activeCategory)

  async function toggleSaved(id) {
    if (!isAuthenticated) {
      onRequireAuth()
      return
    }
    if (storageLoading || storageError || savingId) return

    const previousIds = savedIds
    const nextIds = previousIds.includes(id)
      ? previousIds.filter((savedId) => savedId !== id)
      : [...previousIds, id]
    setSavedIds(nextIds)
    setSavingId(id)
    setStorageError('')

    try {
      const response = await fetch('/api/student-materials', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ savedStudentDocumentIds: nextIds }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`)
      if (!Array.isArray(result.savedStudentDocumentIds)
        || result.savedStudentDocumentIds.some((savedId) => !studentDocuments.some((item) => item.id === savedId))) {
        throw new Error('Сервер вернул некорректный список сохранённых материалов.')
      }
      setSavedIds(result.savedStudentDocumentIds)
    } catch (error) {
      setSavedIds(previousIds)
      setStorageError(`Не удалось сохранить материалы: ${error.message}`)
    } finally {
      setSavingId('')
    }
  }

  function openDocument(document, page, searchQuery, sectionId = '') {
    onOpenDocument({
      ...document,
      url: `/student-documents/${document.fileName}`,
      initialPage: page,
      initialSearch: searchQuery,
      initialSectionId: sectionId,
      studentLibrary: true,
    })
  }

  async function copyPageLink(document, page, sectionId = '') {
    const url = new URL(window.location.href)
    url.searchParams.set('studentDoc', document.id)
    url.searchParams.set('page', String(page))
    if (sectionId) url.searchParams.set('section', sectionId)
    else url.searchParams.delete('section')

    try {
      await navigator.clipboard.writeText(url.href)
      setCopyStatus('Ссылка на страницу скопирована.')
    } catch {
      setCopyStatus('Не удалось скопировать ссылку. Проверьте разрешение на доступ к буферу обмена.')
    }
  }

  const hasLocalDocuments = documents.some((document) => document.localAvailable)

  return (
    <section className="student-library" id="library" aria-labelledby="student-library-title">
      <div className="student-library__eyebrow">COURTTRACK / БИБЛИОТЕКА ПРАКТИКИ</div>
      <div className="student-library__heading">
        <div>
          <span className="section-kicker">РАЗДЕЛ ДЛЯ ОБУЧЕНИЯ</span>
          <h1 id="student-library-title">Студентам</h1>
          <p>Официальные обзоры и постановления Верховного Суда РФ для изучения судебной практики.</p>
        </div>
        <div className="student-library__count">
          <strong>{studentDocuments.length.toString().padStart(2, '0')}</strong>
          <span>документов в каталоге</span>
        </div>
      </div>

      <label className="student-library__search">
        <span aria-hidden="true">⌕</span>
        <input
          aria-label="Поиск по документам и их содержимому"
          maxLength={256}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Название, тема или фраза из локального PDF"
          type="search"
          value={query}
        />
        <span className="student-library__search-hint">ПОИСК ПО БИБЛИОТЕКЕ</span>
      </label>

      <div className="student-library__categories" role="tablist" aria-label="Категории документов">
        {studentCategories.map((category) => {
          const count = category.id === 'saved'
            ? savedIds.length
            : documents.filter((document) => document.category === category.id).length
          return (
            <button
              aria-selected={activeCategory === category.id}
              className={activeCategory === category.id ? 'is-active' : ''}
              key={category.id}
              onClick={() => setActiveCategory(category.id)}
              role="tab"
              type="button"
            >
              {category.label}<span>{count}</span>
            </button>
          )
        })}
      </div>

      {(indexError || storageError) && (
        <div className="student-library__error" role="alert">{indexError || storageError}</div>
      )}
      {storageError && indexError && (
        <div className="student-library__error" role="alert">{storageError}</div>
      )}
      {copyStatus && <p className="student-library__copy-status" role="status">{copyStatus}</p>}

      {query.trim() ? (
        <section className="student-library__results" aria-labelledby="student-search-results">
          <div className="student-library__section-heading">
            <div>
              <span className="section-kicker">ПОЛНОТЕКСТОВЫЙ ПОИСК</span>
              <h2 id="student-search-results">Результаты поиска</h2>
            </div>
            <span>{searchResults.length} совпадений</span>
          </div>
          {indexLoading ? (
            <p className="student-library__empty-inline">Загружаем индекс локальных документов…</p>
          ) : searchResults.length === 0 && !hasLocalDocuments ? (
            <div className="student-library__empty">
              <h3>Локальные PDF пока недоступны</h3>
              <p>Полнотекстовый поиск работает только по документам, сохранённым в библиотеке.</p>
            </div>
          ) : searchResults.length === 0 ? (
            <div className="student-library__empty">
              <h3>Совпадений не найдено</h3>
              <p>Попробуйте другое слово или фразу из документа.</p>
            </div>
          ) : (
            <div className="student-search-results">
              {searchResults.map((result, index) => (
                <article className="student-search-result" key={`${result.document.id}-${result.page}-${index}`}>
                  <div>
                    <h3>{result.document.title}</h3>
                    <span>
                      {result.paragraphTitle
                        || result.sectionPath.join(' › ')
                        || (result.metadataMatch ? 'Совпадение в каталоге' : 'Раздел не определён')}
                    </span>
                    <p>{result.metadataMatch
                      ? result.text
                      : <MatchSnippet query={deferredQuery} text={result.text} />}</p>
                    {!result.metadataMatch && <small>Страница PDF {result.page}</small>}
                  </div>
                  {result.document.localAvailable ? (
                    <div className="student-search-result__actions">
                      <button
                        onClick={() => openDocument(
                          result.document,
                          result.page ?? 1,
                          result.metadataMatch ? '' : deferredQuery,
                          result.paragraphId ?? result.sectionId ?? '',
                        )}
                        type="button"
                      >
                        {result.metadataMatch ? 'Открыть PDF' : 'Открыть страницу'}
                      </button>
                      <button
                        onClick={() => copyPageLink(result.document, result.page ?? 1, result.paragraphId)}
                        type="button"
                      >
                        Скопировать ссылку
                      </button>
                    </div>
                  ) : (
                    <span className="student-document-unavailable">Локальная копия пока недоступна</span>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      ) : (
        <section className="student-library__catalog" aria-labelledby="student-category-title">
          <div className="student-library__section-heading">
            <div>
              <span className="section-kicker">КАТАЛОГ ДОКУМЕНТОВ</span>
              <h2 id="student-category-title">
                {studentCategories.find((category) => category.id === activeCategory)?.label}
              </h2>
            </div>
            {indexLoading && <span>Проверяем локальные копии…</span>}
          </div>

          {activeCategory === 'saved' && storageError ? (
            <div className="student-library__empty">
              <h3>Сохранённые материалы недоступны</h3>
              <p>Проверьте подключение к хранилищу и обновите страницу.</p>
            </div>
          ) : activeCategory === 'saved' && storageLoading ? (
            <p className="student-library__empty-inline">Загружаем сохранённые материалы…</p>
          ) : activeCategory === 'saved' && !storageLoading && visibleDocuments.length === 0 ? (
            <div className="student-library__empty student-library__empty--saved">
              <span className="student-library__empty-mark" aria-hidden="true">⌑</span>
              <h3>Сохранённых материалов пока нет</h3>
              <p>Нажмите на закладку документа, чтобы он появился в этом разделе.</p>
            </div>
          ) : visibleDocuments.length === 0 ? (
            <div className="student-library__empty">
              <h3>В этой категории пока нет сохранённых документов</h3>
            </div>
          ) : (
            <div className="student-document-grid">
              {visibleDocuments.map((document) => (
                <DocumentCard
                  document={document}
                  key={document.id}
                  onOpen={openDocument}
                  onToggleSaved={toggleSaved}
                  saveDisabled={isAuthenticated && (storageLoading || Boolean(storageError) || Boolean(savingId))}
                  saved={savedIds.includes(document.id)}
                />
              ))}
            </div>
          )}
        </section>
      )}
    </section>
  )
}
