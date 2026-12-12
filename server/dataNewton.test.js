import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createDataNewtonClient,
  DataNewtonError,
  normalizeDataNewtonResponse,
} from './dataNewton.js'

const CASE_NUMBER = 'А40-11834/2026'

test('DataNewton client searches by participant and normalizes case cards', async () => {
  let requestUrl
  let requestOptions
  const client = createDataNewtonClient('test-api-key', async (url, options) => {
    requestUrl = new URL(url)
    requestOptions = options
    return Response.json({
      data: [{
        first_number: CASE_NUMBER,
        dispute: 'Договорный спор',
        status: 'В производстве',
        date_update: '2026-11-09',
        plaintiffs: ['ООО Истец'],
        respondents: ['АО Ответчик'],
      }],
    })
  })

  const cases = await client.search({ participant: '7707083893' })

  assert.equal(requestUrl.origin, 'https://api.datanewton.ru')
  assert.equal(requestUrl.pathname, '/v1/arbitration/batch-cases')
  assert.equal(requestUrl.searchParams.get('key'), 'test-api-key')
  assert.equal(requestUrl.searchParams.get('limit'), '20')
  assert.equal(requestUrl.searchParams.get('offset'), '0')
  assert.equal(requestOptions.method, 'POST')
  assert.deepEqual(JSON.parse(requestOptions.body), {
    participant: '7707083893',
    need_document: true,
  })
  assert.equal(requestOptions.headers.Accept, 'application/json')
  assert.equal(requestOptions.headers['Content-Type'], 'application/json')
  assert.deepEqual(cases[0], {
    id: CASE_NUMBER,
    source: 'datanewton',
    status: 'В производстве',
    category: 'Договорный спор',
    date_update: '2026-11-09',
    claimantNames: ['ООО Истец'],
    respondentNames: ['АО Ответчик'],
    date: '2026-11-09',
  })
  assert.equal(Object.hasOwn(cases[0], 'raw'), false)
})

test('DataNewton client searches by case_num', async () => {
  let requestBody
  const client = createDataNewtonClient('test-api-key', async (_url, options) => {
    requestBody = JSON.parse(options.body)
    return Response.json({ data: [{ case_numbers: [CASE_NUMBER] }] })
  })

  const cases = await client.search({ case_num: CASE_NUMBER })

  assert.deepEqual(requestBody, { case_num: 'A40-11834/2026', need_document: true })
  assert.equal(cases[0].id, CASE_NUMBER)
})

test('DataNewton client canonicalizes Cyrillic А in case_num filters', async () => {
  let requestBody
  const client = createDataNewtonClient('test-api-key', async (_url, options) => {
    requestBody = JSON.parse(options.body)
    return Response.json({ data: [] })
  })

  await client.search({ case_num: 'А40-1000/2024' })

  assert.deepEqual(requestBody, { case_num: 'A40-1000/2024', need_document: true })
})

test('DataNewton extracts participant names without exposing registration identifiers', () => {
  const [stringParties] = normalizeDataNewtonResponse({
    data: [{
      first_number: CASE_NUMBER,
      plaintiffs: 'ООО Истец',
      respondents: '7707083893',
    }],
  })
  assert.deepEqual(stringParties.claimantNames, ['ООО Истец'])
  assert.deepEqual(stringParties.respondentNames, [])

  const [objectParties] = normalizeDataNewtonResponse({
    data: [{
      first_number: CASE_NUMBER,
      plaintiffs: { name: 'ООО Истец', inn: '7707083893', ogrn: '1027700000000' },
      respondents: { norm_name: 'АО Ответчик', inn: '7707083894' },
    }],
  })
  assert.deepEqual(objectParties.claimantNames, ['ООО Истец'])
  assert.deepEqual(objectParties.respondentNames, ['АО Ответчик'])
  for (const field of ['raw', 'plaintiffs', 'respondents', 'inn', 'ogrn']) {
    assert.equal(Object.hasOwn(objectParties, field), false)
  }

  const [arrayParties] = normalizeDataNewtonResponse({
    data: [{
      first_number: CASE_NUMBER,
      plaintiffs: [
        { name: 'ООО Истец', inn: '7707083893' },
        { norm_name: 'АО Соистец', ogrn: '1027700000000' },
        { inn: '7707083895', ogrn: '1027700000001' },
      ],
      respondents: [{ name: 'АО Ответчик' }],
    }],
  })
  assert.deepEqual(arrayParties.claimantNames, ['ООО Истец', 'АО Соистец'])
  assert.deepEqual(arrayParties.respondentNames, ['АО Ответчик'])
  assert.equal(Object.hasOwn(arrayParties, 'plaintiffs'), false)
  assert.equal(Object.hasOwn(arrayParties, 'raw'), false)
})

test('DataNewton documents expose only display fields and direct URLs', () => {
  const documents = [{
    value: 'Решение по делу',
    document_type: 'Судебный акт',
    creation_date: '2026-03-04',
    url: 'https://documents.example/case.pdf',
    document_id: 'internal-id',
  }, {
    value: 'Определение',
    document_type: 'Определение',
    creation_date: '2026-03-05',
    url: 'https://documents.example/order.pdf',
  }]
  const [caseItem] = normalizeDataNewtonResponse({
    data: [{ first_number: CASE_NUMBER, documents }],
  })

  assert.deepEqual(caseItem.documentItems, documents.map((document) => ({
    title: document.value,
    type: document.document_type,
    creationDate: document.creation_date,
    url: document.url,
  })))
  assert.equal(Object.hasOwn(caseItem, 'documents'), false)
  assert.equal(Object.hasOwn(caseItem, 'raw'), false)
  assert.equal(Object.hasOwn(caseItem.documentItems[0], 'document_id'), false)

  const [unsupportedDocumentShape] = normalizeDataNewtonResponse({
    data: [{ first_number: CASE_NUMBER, documents: 'unparsed source data' }],
  })
  assert.deepEqual(unsupportedDocumentShape.documentItems, [])
  assert.equal(Object.hasOwn(unsupportedDocumentShape, 'documents'), false)
})

test('DataNewton normalization preserves confirmed fields without fabricating missing ones', () => {
  const record = {
    first_number: CASE_NUMBER,
    case_numbers: [CASE_NUMBER],
    dispute: 'Договорный спор',
    status: 'В производстве',
    court: 'Арбитражный суд города Москвы',
    plaintiffs: [{ name: 'ООО Истец' }],
    respondents: [{ name: 'АО Ответчик' }],
    sum: 125_000,
    case_id: 'case-123',
    date_start: '2026-01-02',
    date_update: '2026-03-04',
    updated_at: '2026-03-05',
    instances: [
      { instance_name: 'Арбитражный суд города Москвы', instance_num: 1, private_field: 'retained' },
      { instance_name: 'Девятый арбитражный апелляционный суд', instance_num: 2 },
    ],
    document_types: ['Решение'],
    documents: [{ document_id: 'doc-1' }],
    kad_arbitr_link: 'https://kad.arbitr.ru/Card/example',
    result_type: 'KAD',
  }
  const [caseItem] = normalizeDataNewtonResponse({ data: [record] })

  for (const field of [
    'raw',
    'first_number',
    'case_numbers',
    'dispute',
    'plaintiffs',
    'respondents',
    'sum',
    'case_id',
    'instances',
    'document_types',
    'documents',
    'result_type',
  ]) {
    assert.equal(Object.hasOwn(caseItem, field), false)
  }
  assert.equal(caseItem.category, record.dispute)
  assert.equal(caseItem.court, record.court)
  assert.equal(caseItem.status, record.status)
  assert.deepEqual(caseItem.claimantNames, ['ООО Истец'])
  assert.deepEqual(caseItem.respondentNames, ['АО Ответчик'])
  assert.equal(caseItem.date_start, record.date_start)
  assert.equal(caseItem.date_update, record.date_update)
  assert.equal(caseItem.updated_at, record.updated_at)
  assert.equal(caseItem.date, record.date_update)
  assert.deepEqual(caseItem.courtInstances, [
    { name: 'Арбитражный суд города Москвы', number: 1 },
    { name: 'Девятый арбитражный апелляционный суд', number: 2 },
  ])
  assert.deepEqual(caseItem.documentItems, [])
  assert.equal(caseItem.kad_arbitr_link, record.kad_arbitr_link)
  assert.equal(caseItem.displaySum, record.sum)
  assert.equal(Object.hasOwn(caseItem, 'movement'), false)
  assert.equal(Object.hasOwn(caseItem, 'lastEvent'), false)

  const [zeroAmountCase] = normalizeDataNewtonResponse({
    data: [{ first_number: CASE_NUMBER, sum: 0 }],
  })
  assert.equal(Object.hasOwn(zeroAmountCase, 'displaySum'), false)

  const [caseWithoutOptionalFields] = normalizeDataNewtonResponse({
    data: [{ first_number: CASE_NUMBER }],
  })
  assert.equal(Object.hasOwn(caseWithoutOptionalFields, 'court'), false)
  assert.equal(Object.hasOwn(caseWithoutOptionalFields, 'status'), false)
  assert.equal(Object.hasOwn(caseWithoutOptionalFields, 'date'), false)
})

test('DataNewton client caps normalized results', async () => {
  const client = createDataNewtonClient('test-api-key', async () => Response.json({
    data: Array.from({ length: 25 }, (_, index) => ({
      first_number: `А40-${index + 1}/2026`,
    })),
  }))

  assert.equal((await client.search({ participant: '7707083893' })).length, 20)
})

test('DataNewton errors do not expose the API key', async () => {
  const apiKey = 'do-not-leak-this-key'
  const client = createDataNewtonClient(apiKey, async () => new Response('forbidden', { status: 403 }))

  await assert.rejects(
    client.search({ participant: '7707083893' }),
    (error) => error instanceof DataNewtonError
      && error.status === 502
      && !error.message.includes(apiKey),
  )
})

test('DataNewton timeouts become sanitized explicit errors', async () => {
  const apiKey = 'do-not-leak-this-key'
  const client = createDataNewtonClient(apiKey, async () => {
    throw Object.assign(new Error(apiKey), { name: 'TimeoutError' })
  })

  await assert.rejects(
    client.search({ participant: '7707083893' }),
    (error) => error instanceof DataNewtonError
      && error.status === 504
      && !error.message.includes(apiKey),
  )
})
