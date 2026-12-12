import { getDatabaseUrl } from './postgres.js'

export function resolveStorageMode(environment = process.env) {
  const isProduction = environment.NODE_ENV === 'production'
  const configuredDatabaseUrl = environment.DATABASE_URL?.trim()

  if (isProduction) {
    if (!configuredDatabaseUrl) {
      throw new Error('DATABASE_URL is required in production.')
    }
    getDatabaseUrl(environment)
    return 'postgres'
  }

  if (configuredDatabaseUrl) {
    getDatabaseUrl(environment)
    return 'postgres'
  }

  const storageMode = environment.COURTTRACK_STORAGE ?? 'local'
  if (storageMode === 'local' || storageMode === 'yandex') return storageMode
  throw new Error('COURTTRACK_STORAGE must be either "local" or "yandex".')
}
