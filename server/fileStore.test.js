import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, test } from 'node:test'
import { createAppServer } from './app.js'
import { createFileStore } from './fileStore.js'

const temporaryDirectories = new Set()
const servers = new Set()

async function createTemporaryFilePath() {
  const directory = await mkdtemp(join(tmpdir(), 'courttrack-file-store-'))
  temporaryDirectories.add(directory)
  return join(directory, 'server', 'data', 'tracked-cases.json')
}

async function startServer(filePath) {
  const server = createAppServer({
    store: createFileStore(filePath),
    logger: { error() {} },
  })
  servers.add(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}

afterEach(async () => {
  await Promise.all([...servers].map((server) => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })))
  servers.clear()

  await Promise.all([...temporaryDirectories].map((directory) => rm(directory, {
    recursive: true,
    force: true,
  })))
  temporaryDirectories.clear()
})

test('GET creates the local data directory and an empty JSON file', async () => {
  const filePath = await createTemporaryFilePath()
  const baseUrl = await startServer(filePath)

  const response = await fetch(`${baseUrl}/api/tracked-cases`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { trackedCaseIds: [] })
  assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), {
    version: 1,
    trackedCaseIds: [],
  })
})

test('tracked IDs survive an API server restart using the same file', async () => {
  const filePath = await createTemporaryFilePath()
  const firstServerUrl = await startServer(filePath)

  const writeResponse = await fetch(`${firstServerUrl}/api/tracked-cases`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trackedCaseIds: ['А40-11834/2026'] }),
  })
  assert.equal(writeResponse.status, 200)

  const [firstServer] = [...servers]
  await new Promise((resolve, reject) => {
    firstServer.close((error) => error ? reject(error) : resolve())
  })
  servers.delete(firstServer)

  const restartedServerUrl = await startServer(filePath)
  const readResponse = await fetch(`${restartedServerUrl}/api/tracked-cases`)
  assert.equal(readResponse.status, 200)
  assert.deepEqual(await readResponse.json(), {
    trackedCaseIds: ['А40-11834/2026'],
  })
})

test('saved student materials share the tracked-case file and survive store recreation', async () => {
  const filePath = await createTemporaryFilePath()
  const firstStore = createFileStore(filePath)
  await firstStore.writeTrackedCaseIds(['А40-11834/2026'])
  await firstStore.writeSavedStudentDocumentIds(['vsrf-review-2-2026'])

  const restartedStore = createFileStore(filePath)
  assert.deepEqual(await restartedStore.readTrackedCaseIds(), ['А40-11834/2026'])
  assert.deepEqual(await restartedStore.readSavedStudentDocumentIds(), ['vsrf-review-2-2026'])
})

test('legacy tracked-case files read with an empty student-material list', async () => {
  const filePath = await createTemporaryFilePath()
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, '{"version":1,"trackedCaseIds":["А40-11834/2026"]}\n', { flag: 'wx' })

  const store = createFileStore(filePath)
  assert.deepEqual(await store.readTrackedCaseIds(), ['А40-11834/2026'])
  assert.deepEqual(await store.readSavedStudentDocumentIds(), [])
})

test('initialization leaves an existing local data file unchanged', async () => {
  const filePath = await createTemporaryFilePath()
  await mkdir(dirname(filePath), { recursive: true })
  const existingContents = '{"version":1,"trackedCaseIds":["А40-11834/2026"]}\n'
  await writeFile(filePath, existingContents, { flag: 'wx' })

  const store = createFileStore(filePath)
  assert.deepEqual(await store.readTrackedCaseIds(), ['А40-11834/2026'])
  assert.equal(await readFile(filePath, 'utf8'), existingContents)
})

test('invalid local JSON is reported and never replaced with an empty list', async () => {
  const filePath = await createTemporaryFilePath()
  await mkdir(dirname(filePath), { recursive: true })
  const existingContents = '{invalid json'
  await writeFile(filePath, existingContents, { flag: 'wx' })

  const store = createFileStore(filePath)
  await assert.rejects(store.readTrackedCaseIds(), /contains invalid JSON/)
  assert.equal(await readFile(filePath, 'utf8'), existingContents)
})

test('invalid tracked IDs are rejected without changing the local file', async () => {
  const filePath = await createTemporaryFilePath()
  const store = createFileStore(filePath)
  await store.readTrackedCaseIds()
  const existingContents = await readFile(filePath, 'utf8')

  await assert.rejects(store.writeTrackedCaseIds(['../../other-file']), TypeError)
  assert.equal(await readFile(filePath, 'utf8'), existingContents)
})
