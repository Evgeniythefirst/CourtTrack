import 'dotenv/config'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { configureHttpTimeouts, createAppServer } from './app.js'
import { createPostgresAuthStorage } from './authStorage.js'
import { createDataNewtonClient } from './dataNewton.js'
import { createFileStore } from './fileStore.js'
import { createPdfProxy } from './pdfProxy.js'
import { createPostgresPool, getSafePostgresErrorDetails } from './postgres.js'
import { verifyPostgresConnection } from './postgresHealth.js'
import { createPostgresStore } from './postgresStore.js'
import { resolveStorageMode } from './storageConfig.js'
import { createYandexDiskStore } from './yandexDisk.js'
import { getServerHost, getServerPort } from './runtimeConfig.js'

const port = getServerPort()
const host = getServerHost()
const staticDir = fileURLToPath(new URL('../dist/', import.meta.url))

const isProduction = process.env.NODE_ENV === 'production'
const storageMode = resolveStorageMode()
const configuredRateLimitSecret = process.env.COURTTRACK_RATE_LIMIT_SECRET?.trim()
if (isProduction && (!configuredRateLimitSecret || configuredRateLimitSecret.length < 32)) {
  throw new Error('COURTTRACK_RATE_LIMIT_SECRET must contain at least 32 characters in production.')
}
const rateLimitSecret = configuredRateLimitSecret || randomBytes(32).toString('base64url')
let store
let authStorage
let pool

if (storageMode === 'postgres') {
  pool = createPostgresPool(process.env, undefined, {
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 30_000,
  })
  pool.on?.('error', (error) => {
    console.error('CourtTrack PostgreSQL pool error.', {
      operation: 'pool',
      ...getSafePostgresErrorDetails(error),
    })
  })
  store = createPostgresStore(pool)
  authStorage = createPostgresAuthStorage(pool)
} else if (storageMode === 'local') {
  store = createFileStore(process.env.COURTTRACK_DATA_PATH?.trim() || undefined)
} else if (storageMode === 'yandex') {
  const token = process.env.YANDEX_DISK_OAUTH_TOKEN?.trim()
  if (!token) {
    throw new Error('YANDEX_DISK_OAUTH_TOKEN is required when COURTTRACK_STORAGE=yandex.')
  }
  store = createYandexDiskStore(token)
}

const dataNewtonApiKey = process.env.DATANEWTON_API_KEY?.trim()
const dataNewton = dataNewtonApiKey ? createDataNewtonClient(dataNewtonApiKey) : undefined
const server = configureHttpTimeouts(createAppServer({
  store,
  authStorage,
  dataNewton,
  pdfProxy: createPdfProxy(),
  staticDir,
  origin: process.env.COURTTRACK_ORIGIN?.trim() || undefined,
  rateLimitSecret,
}))

async function startServer() {
  try {
    if (isProduction && pool) await verifyPostgresConnection(pool)

    server.listen(port, host, () => {
      console.info(`CourtTrack server listening on http://${host}:${port}`)
    })
  } catch (error) {
    await pool?.end?.().catch(() => {})
    console.error('CourtTrack server startup failed.', {
      operation: 'postgres-connection-check',
      ...getSafePostgresErrorDetails(error),
    })
    process.exitCode = 1
  }
}

await startServer()
