import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import './App.css'
import StudentLibrary from './StudentLibrary.jsx'
import { AUTH_MODES, getAuthEndpoint } from './authMode.js'
import {
  getPasswordRequirements,
  isValidAuthEmail,
  isValidRegistrationPassword,
} from './authValidation.js'
import {
  getDocumentAccess,
  safeDocumentUrl,
  safeKadArbitrUrl,
} from '../shared/documentLinks.js'

const PdfViewer = lazy(() => import('./PdfViewer.jsx'))

const demoCases = [
  {
    id: 'А40-11834/2026',
    category: 'Договорный спор',
    status: 'В производстве',
    court: 'Арбитражный суд города Москвы',
    claimant: 'ООО «Северный контур»',
    defendant: 'АО «Меридиан Логистика»',
    movement: 'Подготовка к предварительному заседанию',
    lastEvent: 'Предварительное заседание назначено',
    date: '9 ноября 2026',
    step: 2,
  },
  {
    id: 'А43-19656/2015',
    source: 'local-demo',
    additionalCaseNumber: 'Ф01-1018/2016',
    status: 'Рассмотрение дела завершено',
    startDate: '03.08.2015',
    duration: '7 месяцев 6 дней',
    court: 'Арбитражный суд Нижегородской области',
    cassationCourt: 'Арбитражный суд Волго-Вятского округа',
    claimant: 'ООО «Эра»',
    defendant: 'Нижегородская Епархия Русской Православной Церкви',
    documentItems: [
      {
        title: 'Прекратить производство по делу, утвердить мировое соглашение',
        type: 'Определение',
        creationDate: '15.10.2015',
        court: 'Арбитражный суд Нижегородской области',
        pages: 3,
        url: '/demo-documents/A43-19656-2015_20151015.pdf',
      },
      {
        title: 'Возвратить кассационную жалобу',
        type: 'Определение',
        creationDate: '09.03.2016',
        court: 'Арбитражный суд Волго-Вятского округа',
        pages: 2,
        url: '/demo-documents/A43-19656-2015_20160309.pdf',
      },
    ],
  },
  {
    id: 'А56-39482/2026',
    category: 'Интеллектуальные права',
    status: 'Ожидает заседания',
    court: 'Арбитражный суд Санкт-Петербурга и Ленинградской области',
    claimant: 'ООО «Новый атлас»',
    defendant: 'ИП Романова Е. А.',
    movement: 'Стороны представляют документы',
    lastEvent: 'Поступил отзыв на исковое заявление',
    date: '6 ноября 2026',
    step: 2,
  },
  {
    id: 'А41-07211/2026',
    category: 'Банкротство',
    status: 'Завершено',
    court: 'Арбитражный суд Московской области',
    claimant: 'ООО «Вектор Плюс»',
    defendant: 'ООО «Лабиринт»',
    movement: 'Рассмотрение дела завершено',
    lastEvent: 'Объявлена резолютивная часть решения',
    date: '4 ноября 2026',
    step: 3,
  },
]

function readCsrfCookie() {
  const cookie = document.cookie.split('; ').find((part) => part.startsWith('courttrack-csrf='))
  if (!cookie) return ''
  try {
    return decodeURIComponent(cookie.slice('courttrack-csrf='.length))
  } catch {
    return ''
  }
}

const caseStages = ['Иск', 'Подготовка', 'Заседание']
const detailedStages = [
  ['Поступление иска', 'Материалы поступают в арбитражный суд.'],
  ['Принятие дела к производству', 'Суд проверяет материалы и решает вопрос о принятии заявления.'],
  ['Подготовка дела', 'Уточняются позиции сторон и материалы, необходимые для рассмотрения.'],
  ['Судебное заседание', 'Суд рассматривает доводы участников процесса.'],
  ['Судебный акт', 'Результат рассмотрения дела фиксируется в судебном акте.'],
]

function Icon({ name, size = 18 }) {
  const shared = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  }

  const paths = {
    search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.3 4.3" /></>,
    home: <><path d="m3.5 10 8.5-7 8.5 7" /><path d="M5.5 9v11h13V9M9.5 20v-6h5v6" /></>,
    cases: <><rect x="3.5" y="7" width="17" height="13" rx="2" /><path d="M8 7V4.5h8V7M3.5 12h17M10 12v2h4v-2" /></>,
    book: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 1 4 17.5z" /><path d="M4 17.5A2.5 2.5 0 0 1 6.5 15H20M8 7h8M8 10h6" /></>,
    students: <><path d="m2.5 9 9.5-5 9.5 5-9.5 5z" /><path d="M6 11v5c3.5 3 8.5 3 12 0v-5M21.5 9v6" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.7 1l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.7-1l-1.7.7-1.4-2.4L7.3 15a8 8 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.7-1l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.7 1l1.7-.7 1.4 2.4-1.4 1.1a8 8 0 0 1-.1 2z" /></>,
    user: <><circle cx="12" cy="8" r="3.5" /><path d="M4.5 20a7.5 7.5 0 0 1 15 0" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    arrow: <><path d="M7 17 17 7M7 7h10v10" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    chevron: <path d="m9 18 6-6-6-6" />,
    back: <><path d="m15 18-6-6 6-6" /><path d="M9 12h11" /></>,
  }

  return <svg {...shared}>{paths[name]}</svg>
}

function CaseFlow({ currentStep }) {
  if (!currentStep) return null

  return (
    <div className="case-flow" aria-label={`Этап ${caseStages[currentStep - 1]}`}>
      {caseStages.map((stage, index) => {
        const stageNumber = index + 1
        const state = stageNumber < currentStep ? 'complete' : stageNumber === currentStep ? 'current' : 'future'
        return (
          <div className={`flow-stage flow-stage-${state}`} key={stage}>
            <span className="flow-marker" />
            <span>{stage}</span>
          </div>
        )
      })}
    </div>
  )
}

function formatCaseValue(value) {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return ''
}

function getPartyNames(value) {
  const participants = Array.isArray(value) ? value : [value]
  return participants.filter((participant) => typeof participant === 'string' && participant.trim())
}

function getDisplayDocuments(documents) {
  if (!Array.isArray(documents)) return []
  return documents.map((document) => {
    const url = safeDocumentUrl(document.url, window.location.origin)
    return {
      title: formatCaseValue(document.title),
      type: formatCaseValue(document.type),
      creationDate: formatCaseValue(document.creationDate),
      court: formatCaseValue(document.court),
      pages: formatCaseValue(document.pages),
      url,
    }
  }).filter((document) => document.title || document.type || document.creationDate || document.url)
}

function CaseFact({ label, value }) {
  const formattedValue = formatCaseValue(value)
  if (!formattedValue) return null

  return <div><dt>{label}</dt><dd>{formattedValue}</dd></div>
}

function CourtInstances({ instances }) {
  if (!Array.isArray(instances) || instances.length === 0) return null

  const rows = instances.map((instance, index) => ({
    key: `${formatCaseValue(instance.name)}-${formatCaseValue(instance.number)}-${index}`,
    name: formatCaseValue(instance.name),
    number: formatCaseValue(instance.number),
  })).filter((instance) => instance.name || instance.number)

  if (rows.length === 0) return null

  return (
    <section className="court-instances" aria-labelledby="court-instances-heading">
      <div className="detail-section-title">
        <span className="section-kicker">СУДЕБНЫЙ СОСТАВ</span>
        <h2 id="court-instances-heading">Судебные инстанции</h2>
      </div>
      <ol className="court-instances__list">
        {rows.map((instance) => (
          <li key={instance.key}>
            {instance.number && <span className="court-instances__number">{instance.number}</span>}
            {instance.name && <span>{instance.name}</span>}
          </li>
        ))}
      </ol>
    </section>
  )
}

function DocumentList({ documents, fallbackUrl, onOpen }) {
  const items = getDisplayDocuments(documents)
  if (items.length === 0) return null

  return (
    <>
      <div className="document-library__list">
        {items.map((document, index) => {
          const access = getDocumentAccess(document, fallbackUrl, window.location.origin)
          return (
            <article className="document-item" key={`${document.title}-${document.creationDate}-${index}`}>
              <span className="document-item__icon" aria-hidden="true">PDF</span>
              <div className="document-item__details">
                {document.title && <h3>{document.title}</h3>}
                <div className="document-item__meta">
                  {document.type && <span>{document.type}</span>}
                  {document.creationDate && <time>{document.creationDate}</time>}
                  {document.court && <span>{document.court}</span>}
                  {document.pages && <span>{document.pages} стр.</span>}
                </div>
              </div>
              {access?.kind === 'pdf' ? (
                <button className="document-item__open" onClick={() => onOpen({ ...document, url: access.url })} type="button">
                  Открыть документ
                </button>
              ) : access?.kind === 'kad' ? (
                <div className="document-item__external">
                  <a
                    className="document-item__open"
                    href={access.url}
                    rel="noreferrer"
                    target="_blank"
                  >
                    Открыть карточку в КАД ↗
                  </a>
                  <span className="document-item__external-note">Сайт КАД Арбитр, не PDF в CourtTrack</span>
                </div>
              ) : (
                <span className="document-item__unavailable">Ссылка недоступна</span>
              )}
            </article>
          )
        })}
      </div>
    </>
  )
}

function DocumentLibrary({ documents, fallbackUrl, onOpen }) {
  const items = getDisplayDocuments(documents)
  if (items.length === 0) return null

  return (
    <section className="document-library" aria-labelledby="documents-heading">
      <div className="detail-section-title">
        <span className="section-kicker">МАТЕРИАЛЫ ДЕЛА</span>
        <h2 id="documents-heading">Судебные документы</h2>
      </div>
      <DocumentList documents={items} fallbackUrl={fallbackUrl} onOpen={onOpen} />
    </section>
  )
}

function CaseCard({ caseItem, isTracked, isAuthenticated, trackingReady, onToggleTracked, onOpen }) {
  const category = formatCaseValue(caseItem.category)
  const status = formatCaseValue(caseItem.status)
  const claimantNames = getPartyNames(caseItem.claimantNames ?? caseItem.claimant)
  const respondentNames = getPartyNames(caseItem.respondentNames ?? caseItem.defendant)
  const court = formatCaseValue(caseItem.court)
  const movement = formatCaseValue(caseItem.movement)
  const lastEvent = formatCaseValue(caseItem.lastEvent)
  const date = formatCaseValue(caseItem.date)
  const statusClass = ['Завершено', 'Рассмотрение дела завершено'].includes(caseItem.status) ? 'status-complete' : 'status-active'

  return (
    <article
      className="case-card"
      onClick={(event) => {
        if (!event.target.closest('button')) onOpen(caseItem)
      }}
      aria-label={`Открыть дело ${caseItem.id}`}
    >
      <div className="case-card-topline">
        {category && <span className="case-category">{category}</span>}
        {status && (
          <span className={`case-status ${statusClass}`}>
            <span className="status-dot" />{status}
          </span>
        )}
      </div>
      <button className="case-number" onClick={() => onOpen(caseItem)} type="button">{caseItem.id}</button>
      {(claimantNames.length > 0 || respondentNames.length > 0) && (
        <div className="case-parties">
          {claimantNames.map((name, index) => <span key={`plaintiff-${index}`}>{name}</span>)}
          {claimantNames.length > 0 && respondentNames.length > 0 && <span className="party-separator">против</span>}
          {respondentNames.map((name, index) => <span key={`respondent-${index}`}>{name}</span>)}
        </div>
      )}
      {court && (
        <div className="case-court">
          <span className="court-mark" aria-hidden="true">А</span>
          <span>{court}</span>
        </div>
      )}
      {movement && (
        <div className="case-movement">
          <span className="micro-label">ДВИЖЕНИЕ ДЕЛА</span>
          <span>{movement}</span>
        </div>
      )}
      <CaseFlow currentStep={caseItem.step} />
      {(lastEvent || date) && (
        <div className="case-last-event">
          <div>
            {lastEvent && (
              <>
                <span className="micro-label">ПОСЛЕДНЕЕ СОБЫТИЕ</span>
                <p>{lastEvent}</p>
              </>
            )}
          </div>
          {date && <time>{date}</time>}
        </div>
      )}
      <button
        className={`track-button ${isTracked ? 'is-tracked' : ''}`}
        onClick={(event) => {
          event.stopPropagation()
          onToggleTracked(caseItem.id)
        }}
        type="button"
        aria-pressed={isTracked}
        disabled={isAuthenticated && !trackingReady}
      >
        <Icon name={isTracked ? 'cases' : 'plus'} size={15} />
        {isTracked ? 'В моих делах' : 'Отслеживать'}
      </button>
    </article>
  )
}

function CaseDetail({ caseItem, isTracked, isAuthenticated, trackingReady, onToggleTracked, onOpenDocument, onBack }) {
  const isDataNewtonCase = caseItem.source === 'datanewton'
  const isLocalDemoCase = caseItem.source === 'local-demo'
  const isDemoCase = !isDataNewtonCase && caseItem.source !== 'tracked-placeholder'
  const activeStage = isDemoCase && !isLocalDemoCase
    ? caseItem.status === 'Завершено' ? detailedStages.length : 3
    : null
  const statusClass = ['Завершено', 'Рассмотрение дела завершено'].includes(caseItem.status) ? 'status-complete' : 'status-active'
  const claimantNames = getPartyNames(isDataNewtonCase ? caseItem.claimantNames : caseItem.claimant)
  const respondentNames = getPartyNames(isDataNewtonCase ? caseItem.respondentNames : caseItem.defendant)
  const category = formatCaseValue(caseItem.category)
  const status = formatCaseValue(caseItem.status)
  const court = typeof caseItem.court === 'string' ? caseItem.court : ''
  const kadArbitrLink = safeKadArbitrUrl(caseItem.kad_arbitr_link)
  const trackButton = (
    <button
      className={`detail-track-button ${isTracked ? 'is-tracked' : ''}`}
      onClick={() => onToggleTracked(caseItem.id)}
      type="button"
      aria-pressed={isTracked}
      disabled={isAuthenticated && !trackingReady}
    >
      <Icon name={isTracked ? 'cases' : 'plus'} size={16} />
      {isTracked ? 'В моих делах' : 'Отслеживать дело'}
    </button>
  )

  return (
    <div className="case-detail">
      <button className="back-link" onClick={onBack} type="button"><Icon name="back" size={17} />К списку дел</button>

      <section className="detail-heading">
        <div>
          <span className="section-kicker">
            КАРТОЧКА ДЕЛА {isDataNewtonCase && <><span>/</span> DATANEWTON</>}
          </span>
          <h1>{caseItem.id}</h1>
          {category && <p>{category}</p>}
          {kadArbitrLink && (
            <a className="kad-case-link" href={kadArbitrLink} rel="noreferrer" target="_blank">
              Карточка дела в КАД
            </a>
          )}
        </div>
        <div className="detail-heading-actions">
          {status && <span className={`case-status ${statusClass}`}><span className="status-dot" />{status}</span>}
          {trackButton}
        </div>
      </section>

      <section className="detail-overview" aria-labelledby="overview-heading">
        <div className="detail-section-title">
          <span className="section-kicker">ОБЩИЕ СВЕДЕНИЯ</span>
          <h2 id="overview-heading">Стороны и суд</h2>
        </div>
        <div className="overview-grid">
          {(claimantNames.length > 0 || respondentNames.length > 0) && (
            <div className="overview-parties">
              {claimantNames.length > 0 && (
                <div className="party-block">
                  <span className="micro-label">ИСТЕЦ</span>
                  {claimantNames.map((name, index) => <strong key={`${name}-${index}`}>{name}</strong>)}
                </div>
              )}
              {claimantNames.length > 0 && respondentNames.length > 0 && <div className="party-divider"><span>против</span></div>}
              {respondentNames.length > 0 && (
                <div className="party-block">
                  <span className="micro-label">ОТВЕТЧИК</span>
                  {respondentNames.map((name, index) => <strong key={`${name}-${index}`}>{name}</strong>)}
                </div>
              )}
            </div>
          )}
          <dl className="case-facts">
            <CaseFact label={isLocalDemoCase ? 'Суд первой инстанции' : 'Суд'} value={court} />
            {isDemoCase && !isLocalDemoCase && <CaseFact label="Судья" value="Не указан" />}
            <CaseFact label="Категория" value={category} />
            <CaseFact label="Статус" value={status} />
            {isLocalDemoCase && <CaseFact label="Дополнительный номер" value={caseItem.additionalCaseNumber} />}
            {isLocalDemoCase && <CaseFact label="Суд кассационной инстанции" value={caseItem.cassationCourt} />}
            {isLocalDemoCase && <CaseFact label="Дата начала" value={caseItem.startDate} />}
            {isLocalDemoCase && <CaseFact label="Продолжительность" value={caseItem.duration} />}
            {isDataNewtonCase && <CaseFact label="Сумма" value={caseItem.displaySum} />}
            {isDataNewtonCase && <CaseFact label="Дата начала" value={caseItem.date_start} />}
            {isDataNewtonCase && <CaseFact label="Дата обновления" value={caseItem.date_update ?? caseItem.updated_at} />}
          </dl>
        </div>
      </section>

      {isDataNewtonCase && <CourtInstances instances={caseItem.courtInstances} />}

      {isDemoCase && !isLocalDemoCase && (
        <div className="detail-columns">
          <section className="detail-panel detail-timeline" aria-labelledby="timeline-heading">
            <div className="detail-section-title">
              <span className="section-kicker">ЭТАПЫ ДЕЛА</span>
              <h2 id="timeline-heading">Хронология дела</h2>
            </div>
            <ol className="timeline-list">
              {detailedStages.map(([title, description], index) => {
                const stageNumber = index + 1
                const stageState = stageNumber < activeStage ? 'complete' : stageNumber === activeStage ? 'current' : 'future'
                return (
                  <li className={`timeline-item timeline-${stageState}`} key={title}>
                    <span className="timeline-marker" />
                    <div className="timeline-copy">
                      <div className="timeline-title-row">
                        <h3>{title}</h3>
                        <span>{stageState === 'complete' ? 'Завершён' : stageState === 'current' ? 'Текущий этап' : 'Предстоит'}</span>
                      </div>
                      <p>{description}</p>
                      {stageNumber === activeStage && <time>Последнее событие: {caseItem.date}</time>}
                    </div>
                  </li>
                )
              })}
            </ol>
          </section>
          <section className="detail-panel event-panel" aria-labelledby="events-heading">
            <div className="detail-section-title">
              <span className="section-kicker">ПОСЛЕДНЯЯ ЗАПИСЬ</span>
              <h2 id="events-heading">Процессуальные события</h2>
            </div>
            <article className="event-entry">
              <time>{caseItem.date}</time>
              <span className="event-entry-marker" />
              <div>
                <h3>{caseItem.lastEvent}</h3>
                <p>{caseItem.movement}</p>
              </div>
            </article>
          </section>
        </div>
      )}

      {isDemoCase ? (
        <div className="detail-columns detail-supporting-columns">
          <section className="detail-panel supporting-panel" aria-labelledby="hearings-heading">
            <div className="detail-section-title">
              <span className="section-kicker">КАЛЕНДАРЬ</span>
              <h2 id="hearings-heading">Судебные заседания</h2>
            </div>
            <div className="detail-empty-row">
              <span className="supporting-icon"><Icon name="clock" size={17} /></span>
              <p>Сведения о заседаниях не указаны.</p>
            </div>
          </section>
          <section className="detail-panel supporting-panel" aria-labelledby="documents-heading">
            <div className="detail-section-title">
              <span className="section-kicker">МАТЕРИАЛЫ ДЕЛА</span>
              <h2 id="documents-heading">Документы</h2>
            </div>
            {isLocalDemoCase
              ? <DocumentList
                documents={caseItem.documentItems}
                fallbackUrl={kadArbitrLink}
                  onOpen={onOpenDocument}
                />
              : (
                <div className="detail-empty-row">
                  <span className="supporting-icon"><Icon name="book" size={17} /></span>
                  <p>Документы не указаны.</p>
                </div>
              )}
          </section>
        </div>
      ) : isDataNewtonCase ? (
        <DocumentLibrary documents={caseItem.documentItems} fallbackUrl={kadArbitrLink} onOpen={onOpenDocument} />
      ) : null}

      <div className="detail-bottom-action">
        <div><span className="section-kicker">СЛЕДИТЕ ЗА ДВИЖЕНИЕМ</span><p>Добавьте дело в список, чтобы быстро вернуться к нему.</p></div>
        {trackButton}
      </div>
      {isDataNewtonCase && <p className="detail-disclaimer">Сведения показаны по данным DataNewton и КАД.</p>}
      {caseItem.source === 'tracked-placeholder' && (
        <p className="detail-disclaimer">Дело сохранено в отслеживаемых. Выполните поиск по номеру, чтобы загрузить сведения.</p>
      )}
    </div>
  )
}

function LoginPage({ error, onLogin, onRegister, onCancel }) {
  const [mode, setMode] = useState(AUTH_MODES.LOGIN)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [formError, setFormError] = useState('')
  const passwordRequirements = getPasswordRequirements(password)

  function submitAuth(event) {
    event.preventDefault()
    if (!isValidAuthEmail(email)) {
      setFormError('Введите корректный адрес электронной почты.')
      return
    }
    if (!password) {
      setFormError('Введите пароль.')
      return
    }
    if (mode === AUTH_MODES.REGISTER && !isValidRegistrationPassword(password)) {
      setFormError('Пароль должен содержать от 10 до 1024 символов.')
      return
    }
    setFormError('')
    const normalizedEmail = email.trim().toLowerCase()
    if (mode === AUTH_MODES.REGISTER) {
      onRegister(normalizedEmail, password)
    } else {
      onLogin(normalizedEmail, password)
    }
  }

  function switchMode(nextMode) {
    setMode(nextMode)
    setFormError('')
  }

  return (
    <main className="login-screen">
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-brand">
          <span className="brand-symbol">C</span>
          <span>CourtTrack</span>
        </div>
        <span className="section-kicker login-kicker">ДОСТУП К РАБОЧЕЙ ОБЛАСТИ</span>
        <h1 id="login-title">{mode === AUTH_MODES.REGISTER ? 'Регистрация в CourtTrack' : 'Вход в CourtTrack'}</h1>
        <p className="login-description">{mode === AUTH_MODES.REGISTER ? 'Создайте аккаунт, чтобы сохранять свои дела и материалы.' : 'Войдите, чтобы продолжить работу с судебными делами.'}</p>
        <form className="login-form" onSubmit={submitAuth}>
          <label htmlFor="login-email">Электронная почта</label>
          <input
            autoComplete="email"
            id="login-email"
            onChange={(event) => {
              setEmail(event.target.value)
              setFormError('')
            }}
            required
            type="email"
            value={email}
          />
          <label htmlFor="login-password">Пароль</label>
          <input
            autoComplete={mode === AUTH_MODES.REGISTER ? 'new-password' : 'current-password'}
            aria-describedby={mode === AUTH_MODES.REGISTER ? 'password-requirements' : undefined}
            id="login-password"
            onChange={(event) => {
              setPassword(event.target.value)
              setFormError('')
            }}
            required
            type="password"
            value={password}
          />
          {mode === AUTH_MODES.REGISTER && (
            <div className="password-requirements" id="password-requirements" aria-live="polite">
              <p className="password-requirements__title">Требования к паролю</p>
              <ul>
                <li className={passwordRequirements.minLength ? 'is-met' : ''}>
                  <span aria-hidden="true">{passwordRequirements.minLength ? '✓' : '○'}</span>
                  Не менее 10 символов
                </li>
                <li className={passwordRequirements.maxLength ? 'is-met' : ''}>
                  <span aria-hidden="true">{passwordRequirements.maxLength ? '✓' : '○'}</span>
                  Не более 1024 символов
                </li>
              </ul>
            </div>
          )}
          {(formError || error) && <p className="login-error" role="alert">{formError || error}</p>}
          <button className="button login-submit" type="submit">{mode === AUTH_MODES.REGISTER ? 'Зарегистрироваться' : 'Войти'}</button>
        </form>
        <p className="login-note">Вход защищён серверной сессией. Сохранённые дела и материалы доступны только вашему аккаунту.</p>
        <div className="login-secondary-actions">
          {onCancel && <button className="text-action" onClick={onCancel} type="button">Вернуться к просмотру</button>}
          {mode === AUTH_MODES.REGISTER ? (
            <button className="text-action" onClick={() => switchMode(AUTH_MODES.LOGIN)} type="button">Уже есть аккаунт? Войти</button>
          ) : (
            <button className="text-action" onClick={() => switchMode(AUTH_MODES.REGISTER)} type="button">Зарегистрироваться</button>
          )}
        </div>
      </section>
    </main>
  )
}

function AuthPrompt({ onLogin, onClose }) {
  return (
    <div className="auth-prompt-backdrop" role="presentation" onClick={onClose}>
      <section className="auth-prompt" role="dialog" aria-labelledby="auth-prompt-title" aria-modal="true" onClick={(event) => event.stopPropagation()}>
        <span className="section-kicker">ПЕРСОНАЛЬНАЯ ФУНКЦИЯ</span>
        <h2 id="auth-prompt-title">Войдите, чтобы сохранить дело</h2>
        <p>Отслеживаемые дела и личные материалы требуют демонстрационного входа. Просмотр и поиск доступны без авторизации.</p>
        <div className="auth-prompt__actions">
          <button className="button login-submit" onClick={onLogin} type="button">Войти</button>
          <button className="text-action" onClick={onClose} type="button">Продолжить как гость</button>
        </div>
      </section>
    </div>
  )
}

function createTrackedCasePlaceholder(id) {
  return {
    id,
    category: 'Данные дела не загружены',
    status: 'Отслеживается',
    court: 'Суд не загружен',
    claimant: 'Сведения не загружены',
    defendant: 'Сведения не загружены',
    movement: 'Найдите дело по номеру, чтобы загрузить сведения.',
    lastEvent: 'Карточка дела пока не загружена.',
    date: '',
    step: null,
    source: 'tracked-placeholder',
  }
}

function App() {
  const [authUser, setAuthUser] = useState(null)
  const [csrfToken, setCsrfToken] = useState(readCsrfCookie)
  const [authError, setAuthError] = useState('')
  const [showLogin, setShowLogin] = useState(false)
  const [showAuthPrompt, setShowAuthPrompt] = useState(false)
  const [query, setQuery] = useState('')
  const [activeView, setActiveView] = useState(() => (
    new URLSearchParams(window.location.search).has('studentDoc') ? 'students' : 'all'
  ))
  const [trackedCases, setTrackedCases] = useState([])
  const [trackingStatus, setTrackingStatus] = useState('loading')
  const [trackingError, setTrackingError] = useState('')
  const [selectedCaseId, setSelectedCaseId] = useState(null)
  const [selectedDocument, setSelectedDocument] = useState(null)
  const [searchResults, setSearchResults] = useState(null)
  const [searchStatus, setSearchStatus] = useState('idle')
  const [searchSource, setSearchSource] = useState('demo')
  const [searchError, setSearchError] = useState('')
  const [remoteCases, setRemoteCases] = useState([])
  const [caseDataStatus, setCaseDataStatus] = useState('idle')
  const [caseDataError, setCaseDataError] = useState('')
  const searchRef = useRef(null)
  const trackedCasesRef = useRef([])
  const trackingWriteQueue = useRef(Promise.resolve())
  const availableCases = new Map(
    [...demoCases, ...remoteCases].map((caseItem) => [caseItem.id, caseItem]),
  )
  for (const caseItem of demoCases) {
    if (caseItem.source === 'local-demo') availableCases.set(caseItem.id, caseItem)
  }
  const selectedCase = availableCases.get(selectedCaseId)
    ?? (trackedCases.includes(selectedCaseId) ? createTrackedCasePlaceholder(selectedCaseId) : null)
  const selectedCaseNeedsFetch = Boolean(
    selectedCaseId && trackedCases.includes(selectedCaseId) && !availableCases.has(selectedCaseId),
  )

  useEffect(() => {
    let active = true
    fetch('/api/auth/me')
      .then(async (response) => {
        const result = await response.json()
        return response.ok ? result.user : null
      })
      .then((user) => {
        if (!active) return
        setAuthUser(user?.email ? user : null)
        setCsrfToken(readCsrfCookie())
      })
      .catch(() => {
        if (active) setAuthUser(null)
      })
    return () => { active = false }
  }, [])

  function openStudentLibraryDocument(document) {
    const url = new URL(window.location.href)
    const currentDocumentId = url.searchParams.get('studentDoc')
    url.search = ''
    url.searchParams.set('studentDoc', document.id)
    url.searchParams.set('page', String(document.initialPage ?? 1))
    if (document.initialSectionId) url.searchParams.set('section', document.initialSectionId)
    const historyUrl = `${url.pathname}${url.search}${url.hash}`
    if (currentDocumentId === document.id) window.history.replaceState(window.history.state, '', historyUrl)
    else window.history.pushState({ courtTrackStudentDocument: true }, '', historyUrl)
    setSelectedDocument(document)
  }

  function closeStudentLibraryDocument() {
    const url = new URL(window.location.href)
    url.searchParams.delete('studentDoc')
    url.searchParams.delete('page')
    url.searchParams.delete('section')
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    setSelectedDocument(null)
  }

  useEffect(() => {
    if (!authUser) {
      trackedCasesRef.current = []
      setTrackedCases([])
      setTrackingStatus('locked')
      setTrackingError('')
      return undefined
    }

    let active = true

    async function loadTrackedCases() {
      try {
        const response = await fetch('/api/tracked-cases')
        const result = await response.json()
        if (!response.ok) {
          throw new Error(result.error || `HTTP ${response.status}`)
        }
        if (!Array.isArray(result.trackedCaseIds) || result.trackedCaseIds.some((id) => typeof id !== 'string')) {
          throw new Error('Сервер вернул некорректный список отслеживаемых дел.')
        }

        const loadedIds = result.trackedCaseIds
        if (active) {
          trackedCasesRef.current = loadedIds
          setTrackedCases(loadedIds)
          setTrackingStatus('ready')
          setTrackingError('')
        }
      } catch (error) {
        if (active) {
          setTrackingStatus('error')
          setTrackingError(`Не удалось загрузить отслеживаемые дела: ${error.message}`)
        }
      }
    }

    loadTrackedCases()
    return () => {
      active = false
    }
  }, [authUser])

  useEffect(() => {
    const normalizedQuery = query.trim()
    if (!normalizedQuery) {
      setSearchResults(null)
      setSearchStatus('idle')
      setSearchSource('demo')
      setSearchError('')
      return undefined
    }

    const controller = new AbortController()
    setSearchStatus('loading')
    setSearchError('')
    const timeout = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/cases/search?q=${encodeURIComponent(normalizedQuery)}`, {
          signal: controller.signal,
        })
        const result = await response.json()
        if (!response.ok) {
          throw new Error(result.error || `HTTP ${response.status}`)
        }
        if (result.source === 'demo') {
          setSearchResults(null)
          setSearchSource('demo')
        } else if (result.source === 'datanewton'
          && Array.isArray(result.cases)
          && result.cases.every((caseItem) => caseItem && typeof caseItem.id === 'string')) {
          setSearchResults(result.cases)
          setSearchSource('datanewton')
          setRemoteCases((current) => {
            const casesById = new Map(current.map((caseItem) => [caseItem.id, caseItem]))
            for (const caseItem of result.cases) casesById.set(caseItem.id, caseItem)
            return [...casesById.values()]
          })
        } else {
          throw new Error('Сервер вернул некорректный формат результатов поиска.')
        }
        setSearchStatus('ready')
      } catch (error) {
        if (controller.signal.aborted) return
        setSearchResults([])
        setSearchStatus('error')
        setSearchError(`Не удалось выполнить поиск: ${error.message}`)
      }
    }, 350)

    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [query])

  useEffect(() => {
    if (!selectedCaseNeedsFetch) {
      setCaseDataStatus('idle')
      setCaseDataError('')
      return undefined
    }

    const controller = new AbortController()
    setCaseDataStatus('loading')
    setCaseDataError('')

    async function loadTrackedCase() {
      try {
        const response = await fetch(`/api/cases/search?q=${encodeURIComponent(selectedCaseId)}`, {
          signal: controller.signal,
        })
        const result = await response.json()
        if (!response.ok) {
          throw new Error(result.error || `HTTP ${response.status}`)
        }
        if (result.source !== 'datanewton' || !Array.isArray(result.cases)) {
          throw new Error('Сведения по этому делу недоступны.')
        }

        const caseItem = result.cases.find((item) => item.id === selectedCaseId)
        if (!caseItem) {
          throw new Error('DataNewton не вернул карточку этого дела.')
        }

        setRemoteCases((current) => {
          const casesById = new Map(current.map((item) => [item.id, item]))
          casesById.set(caseItem.id, caseItem)
          return [...casesById.values()]
        })
        setCaseDataStatus('ready')
      } catch (error) {
        if (controller.signal.aborted) return
        setCaseDataStatus('error')
        setCaseDataError(error.message)
      }
    }

    loadTrackedCase()
    return () => controller.abort()
  }, [selectedCaseId, selectedCaseNeedsFetch])

  function matchesQuery(caseItem, value = query.trim()) {
    const searchableText = [
      caseItem.id,
      formatCaseValue(caseItem.additionalCaseNumber),
      formatCaseValue(caseItem.category),
      formatCaseValue(caseItem.court),
      ...getPartyNames(caseItem.claimantNames ?? caseItem.claimant),
      ...getPartyNames(caseItem.respondentNames ?? caseItem.defendant),
    ]
      .join(' ')
      .toLocaleLowerCase('ru')
    return searchableText.includes(value.toLocaleLowerCase('ru'))
  }

  const localDemoMatches = demoCases.filter((caseItem) => (
    caseItem.source === 'local-demo' && matchesQuery(caseItem)
  ))
  const localDemoIds = new Set(localDemoMatches.map((caseItem) => caseItem.id))
  const searchMatches = (searchResults ?? demoCases)
    .filter((caseItem) => matchesQuery(caseItem) && !localDemoIds.has(caseItem.id))

  const visibleCases = activeView === 'tracked'
    ? trackedCases
      .map((id) => availableCases.get(id) ?? createTrackedCasePlaceholder(id))
      .filter((caseItem) => matchesQuery(caseItem))
    : searchStatus === 'loading'
      ? []
      : [...searchMatches, ...localDemoMatches]

  function showAllCases() {
    setSelectedCaseId(null)
    setActiveView('all')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  function focusSearch() {
    setSelectedCaseId(null)
    setActiveView('all')
    document.getElementById('search')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    window.setTimeout(() => searchRef.current?.focus(), 250)
  }

  function showTrackedCases() {
    if (!authUser) {
      setShowAuthPrompt(true)
      return
    }
    setSelectedCaseId(null)
    setActiveView('tracked')
    document.getElementById('latest-cases')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function showStudentLibrary() {
    setSelectedCaseId(null)
    setQuery('')
    setSearchResults(null)
    setSearchStatus('idle')
    setSearchError('')
    setActiveView('students')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  function toggleTrackedCase(caseId) {
    if (!authUser) {
      setShowAuthPrompt(true)
      return
    }
    if (trackingStatus !== 'ready') return

    const operation = trackingWriteQueue.current.then(async () => {
      const current = trackedCasesRef.current
      const next = current.includes(caseId)
        ? current.filter((id) => id !== caseId)
        : [...current, caseId]
      const response = await fetch('/api/tracked-cases', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ trackedCaseIds: next }),
      })
      const result = await response.json()
      if (!response.ok) {
        throw new Error(result.error || `HTTP ${response.status}`)
      }
      if (!Array.isArray(result.trackedCaseIds) || result.trackedCaseIds.some((id) => typeof id !== 'string')) {
        throw new Error('Сервер вернул некорректный список отслеживаемых дел.')
      }

      const savedIds = result.trackedCaseIds
      trackedCasesRef.current = savedIds
      setTrackedCases(savedIds)
      setTrackingError('')
    })

    trackingWriteQueue.current = operation.catch((error) => {
      setTrackingError(`Не удалось сохранить отслеживаемые дела: ${error.message}`)
    })
  }

  function openCase(caseItem) {
    setSelectedCaseId(caseItem.id)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  function openDocument(document) {
    setSelectedDocument(document)
  }

  function scrollToSection(sectionId) {
    document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const sectionTitle = activeView === 'tracked' ? 'Мои дела' : query.trim() ? 'Результаты поиска' : 'Последние дела'

  async function signIn(email, password) {
    try {
      const response = await fetch(getAuthEndpoint(AUTH_MODES.LOGIN), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`)
      setAuthUser(result.user)
      setCsrfToken(result.csrfToken || readCsrfCookie())
      setAuthError('')
      setShowLogin(false)
    } catch (error) {
      setAuthError(error.message || 'Не удалось выполнить вход.')
    }
  }

  async function signUp(email, password) {
    try {
      const response = await fetch(getAuthEndpoint(AUTH_MODES.REGISTER), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`)
      setAuthUser(result.user)
      setCsrfToken(result.csrfToken || readCsrfCookie())
      setAuthError('')
      setShowLogin(false)
    } catch (error) {
      setAuthError(error.message || 'Не удалось зарегистрировать аккаунт.')
    }
  }

  async function signOut() {
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrfToken },
      })
      if (!response.ok) throw new Error('Не удалось завершить сессию.')
      setAuthUser(null)
      setCsrfToken('')
      setAuthError('')
    } catch (error) {
      setAuthError(error.message || 'Не удалось завершить сессию. Попробуйте ещё раз.')
    }
  }

  if (showLogin) return <LoginPage error={authError} onLogin={signIn} onRegister={signUp} onCancel={() => setShowLogin(false)} />
  if (selectedDocument) {
    return (
      <Suspense fallback={<main className="pdf-viewer"><p className="pdf-viewer__message">Подготавливаем просмотрщик…</p></main>}>
        <PdfViewer
          document={selectedDocument}
          onBack={selectedDocument.studentLibrary ? closeStudentLibraryDocument : () => setSelectedDocument(null)}
        />
      </Suspense>
    )
  }

  return (
    <>
      <div className="app-shell" id="overview">
      <aside className="sidebar">
        <div className="sidebar-context">
          <span className="context-mark">CT</span>
          <div>
            <span className="micro-label">РАБОЧЕЕ ПРОСТРАНСТВО</span>
            <strong>Арбитражная практика</strong>
          </div>
        </div>
        <nav className="side-navigation" aria-label="Разделы">
          <span className="nav-group-label">РАЗДЕЛЫ</span>
          <button className={`side-link ${activeView === 'all' ? 'is-active' : ''}`} onClick={showAllCases} type="button"><Icon name="home" />Главная</button>
          <button className="side-link" onClick={focusSearch} type="button"><Icon name="search" />Поиск дел</button>
          <button className={`side-link ${activeView === 'tracked' ? 'is-selected' : ''}`} onClick={showTrackedCases} type="button">
            <Icon name="cases" />Мои дела<span className="nav-count">{trackedCases.length}</span>
          </button>
          <button className="side-link" onClick={() => scrollToSection('library')} type="button"><Icon name="book" />Библиотека</button>
          <button className={`side-link ${activeView === 'students' ? 'is-selected' : ''}`} onClick={showStudentLibrary} type="button"><Icon name="students" />Студентам</button>
        </nav>
        <div className="sidebar-note">
          <div><strong>СУДЕБНАЯ ПРАКТИКА</strong><span>Дела, документы и процессуальная история</span></div>
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <a className="brand" href="#overview" onClick={showAllCases} aria-label="CourtTrack — главная">
            <span className="brand-symbol">C</span><span>CourtTrack</span>
          </a>
          <nav className="top-navigation" aria-label="Основная навигация">
            <button className={activeView === 'all' ? 'top-link is-current' : 'top-link'} onClick={showAllCases} type="button">Обзор</button>
            <button className="top-link" onClick={focusSearch} type="button">Поиск дел</button>
            <button className={activeView === 'tracked' ? 'top-link is-current' : 'top-link'} onClick={showTrackedCases} type="button">Мои дела</button>
            <button className={activeView === 'students' ? 'top-link is-current' : 'top-link'} onClick={showStudentLibrary} type="button">Студентам</button>
          </nav>
          <div className="topbar-meta">
            {authUser ? (
              <>
                <span className="account-email" title={authUser.email}>{authUser.email}</span>
                <span className="profile-mark" aria-label={`Профиль ${authUser.email}`}>{authUser.email[0].toLocaleUpperCase('ru')}</span>
                <button className="logout-button" onClick={signOut} type="button">Выйти</button>
              </>
            ) : (
              <button className="logout-button" onClick={() => setShowLogin(true)} type="button">Войти</button>
            )}
          </div>
        </header>

        <main className="page-content">
          {authError && <p className="tracking-message tracking-error" role="alert">{authError}</p>}
          {trackingStatus === 'loading' && <p className="tracking-message" role="status">Загружаем отслеживаемые дела…</p>}
          {trackingError && <p className="tracking-message tracking-error" role="alert">{trackingError}</p>}
          {selectedCaseId && caseDataStatus === 'loading' && <p className="tracking-message" role="status">Загружаем карточку дела…</p>}
          {selectedCaseId && caseDataError && <p className="tracking-message tracking-error" role="alert">{caseDataError}</p>}
          {activeView === 'students' ? (
            <StudentLibrary
              csrfToken={csrfToken}
              isAuthenticated={Boolean(authUser)}
              onOpenDocument={openStudentLibraryDocument}
              onRequireAuth={() => setShowAuthPrompt(true)}
            />
          ) : selectedCase ? (
            <CaseDetail
              caseItem={selectedCase}
              isTracked={trackedCases.includes(selectedCase.id)}
              isAuthenticated={Boolean(authUser)}
              trackingReady={trackingStatus === 'ready'}
              onOpenDocument={openDocument}
              onBack={() => setSelectedCaseId(null)}
              onToggleTracked={toggleTrackedCase}
            />
          ) : (
            <>
          <div className="page-overline">
            <span>СУДЕБНАЯ ПРАКТИКА</span><span className="overline-divider" /><span>РОССИЙСКАЯ ФЕДЕРАЦИЯ</span>
            <time>22 НОЯБРЯ 2026</time>
          </div>

          <section className="hero-banner" aria-labelledby="hero-title">
            <div className="hero-copy">
              <span className="hero-eyebrow"><span />ПРОСТРАНСТВО АРБИТРАЖНЫХ ДЕЛ</span>
              <h1 id="hero-title">Судебная практика —<br />под контролем.</h1>
              <p>Находите нужные дела, следите за движением и возвращайтесь к важному в одном месте.</p>
              <div className="hero-actions">
                <button className="button button-light" onClick={focusSearch} type="button">Найти дело<Icon name="arrow" size={16} /></button>
                <button className="button button-quiet" onClick={showTrackedCases} type="button">Мои дела<Icon name="chevron" size={15} /></button>
              </div>
            </div>
            <div className="hero-aside">
              <span className="micro-label">ЕДИНОЕ ПРОСТРАНСТВО</span>
              <div className="hero-event-date"><Icon name="cases" size={16} />ДЕЛА И МАТЕРИАЛЫ</div>
              <p>Всё важное по делу — в одном месте</p>
              <span className="hero-case-ref">Поиск · контроль · документы</span>
              <div className="hero-aside-rule" />
              <span className="hero-aside-caption">Рабочее пространство для арбитражной практики</span>
            </div>
          </section>

          <section className="search-section" id="search" aria-label="Поиск арбитражных дел">
            <div className="spotlight-field">
              <Icon name="search" size={21} />
              <input
                ref={searchRef}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setActiveView('all')
                }}
                placeholder="Номер дела или ИНН участника"
                type="search"
                value={query}
                aria-label="Поиск по номеру дела или ИНН участника"
              />
              <span className="search-hint">ПОИСК ПО ДЕЛАМ</span>
            </div>
            <p className="search-caption">
              {searchSource === 'datanewton'
                ? 'Поиск DataNewton по номеру дела или ИНН участника.'
                : 'Введите номер дела или ИНН участника для поиска по судебным делам.'}
            </p>
            {searchStatus === 'loading' && <p className="tracking-message" role="status">Ищем дела…</p>}
            {searchError && <p className="tracking-message tracking-error" role="alert">{searchError}</p>}
          </section>

          <section className="cases-section" id="latest-cases" aria-labelledby="cases-heading">
            <div className="section-heading">
              <div><span className="section-kicker">ОБЗОР ПРАКТИКИ <span> / </span> 01</span><h2 id="cases-heading">{sectionTitle}</h2></div>
              <div className="section-heading-meta">
                <span>{visibleCases.length.toString().padStart(2, '0')} дела</span>
                {activeView === 'tracked' && <button className="text-action" onClick={showAllCases} type="button">Все дела<Icon name="arrow" size={14} /></button>}
              </div>
            </div>
            {visibleCases.length === 0 ? (
              <div className="empty-state">
                <span className="empty-icon"><Icon name={activeView === 'tracked' ? 'cases' : 'search'} size={21} /></span>
                <div>
                  <h3>{activeView === 'tracked' ? 'Пока нет отслеживаемых дел' : 'Ничего не найдено'}</h3>
                  <p>{activeView === 'tracked' ? 'Добавьте дело кнопкой «Отслеживать», чтобы оно появилось здесь.' : 'Измените запрос или попробуйте номер дела, организацию либо участника.'}</p>
                </div>
              </div>
            ) : (
              <div className="case-grid">
                {visibleCases.map((caseItem) => (
                  <CaseCard caseItem={caseItem} isTracked={trackedCases.includes(caseItem.id)} isAuthenticated={Boolean(authUser)} trackingReady={trackingStatus === 'ready'} key={caseItem.id} onOpen={openCase} onToggleTracked={toggleTrackedCase} />
                ))}
              </div>
            )}
          </section>

          <section className="info-grid" aria-label="Дополнительная информация">
            <article className="student-panel" id="students">
              <div className="info-panel-heading"><span className="info-symbol"><Icon name="students" size={18} /></span><span className="section-kicker">РАЗДЕЛ ДЛЯ ОБУЧЕНИЯ</span></div>
              <h2>Студентам</h2>
              <p className="info-lead">Разбирайте дело по этапам — от подачи иска до последнего процессуального события.</p>
              <div className="learning-steps">
                <div><span>01</span><p>Стороны и предмет спора</p></div>
                <div><span>02</span><p>Ход рассмотрения</p></div>
                <div><span>03</span><p>Судебные акты и итоги</p></div>
              </div>
            </article>
            <article className="library-panel" id="library">
              <div className="info-panel-heading"><span className="info-symbol info-symbol-warm"><Icon name="book" size={18} /></span><span className="section-kicker">СПРАВОЧНЫЙ РАЗДЕЛ</span></div>
              <h2>Библиотека</h2>
              <p className="info-lead">Материалы дела в едином контексте процессуальной истории.</p>
              <div className="library-list">
                <div><span>Документы</span><Icon name="arrow" size={15} /></div>
                <div><span>Процессуальные события</span><Icon name="arrow" size={15} /></div>
                <div><span>Судебные заседания</span><Icon name="arrow" size={15} /></div>
              </div>
            </article>
          </section>

          <footer className="page-footer">
            <span>COURTTRACK <span className="footer-separator">/</span> ПРАКТИКА</span>
            <span>Дела, документы и процессуальная история</span>
          </footer>
            </>
          )}
        </main>
      </div>
      </div>
      {showAuthPrompt && <AuthPrompt onLogin={() => { setShowAuthPrompt(false); setShowLogin(true) }} onClose={() => setShowAuthPrompt(false)} />}
    </>
  )
}

export default App
