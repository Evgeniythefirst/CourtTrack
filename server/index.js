import 'dotenv/config'
import { createAppServer } from './app.js'
import { createDataNewtonClient } from './dataNewton.js'
import { createFileStore } from './fileStore.js'
import { createPdfProxy } from './pdfProxy.js'
import { createYandexDiskStore } from './yandexDisk.js'

const port = Number(process.env.PORT ?? 3001)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.')
}

const storageMode = process.env.COURTTRACK_STORAGE ?? 'local'
let store

if (storageMode === 'local') {
  store = createFileStore()
} else if (storageMode === 'yandex') {
  const token = process.env.YANDEX_DISK_OAUTH_TOKEN?.trim()
  if (!token) {
    throw new Error('YANDEX_DISK_OAUTH_TOKEN is required when COURTTRACK_STORAGE=yandex.')
  }
  store = createYandexDiskStore(token)
} else {
  throw new Error('COURTTRACK_STORAGE must be either "local" or "yandex".')
}

const dataNewtonApiKey = process.env.DATANEWTON_API_KEY?.trim()
const dataNewton = dataNewtonApiKey ? createDataNewtonClient(dataNewtonApiKey) : undefined
const server = createAppServer({ store, dataNewton, pdfProxy: createPdfProxy() })

server.listen(port, '127.0.0.1', () => {
  console.info(`CourtTrack API listening on http://127.0.0.1:${port}`)
})
