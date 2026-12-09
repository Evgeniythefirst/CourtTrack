import 'dotenv/config'
import { fileURLToPath } from 'node:url'
import { createAppServer } from './app.js'
import { createDataNewtonClient } from './dataNewton.js'
import { createFileStore } from './fileStore.js'
import { createPdfProxy } from './pdfProxy.js'
import { createYandexDiskStore } from './yandexDisk.js'
import { getServerHost, getServerPort } from './runtimeConfig.js'

const port = getServerPort()
const host = getServerHost()
const staticDir = fileURLToPath(new URL('../dist/', import.meta.url))

const storageMode = process.env.COURTTRACK_STORAGE ?? 'local'
let store

if (storageMode === 'local') {
  store = createFileStore(process.env.COURTTRACK_DATA_PATH?.trim() || undefined)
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
const server = createAppServer({
  store,
  dataNewton,
  pdfProxy: createPdfProxy(),
  staticDir,
})

server.listen(port, host, () => {
  console.info(`CourtTrack server listening on http://${host}:${port}`)
})
