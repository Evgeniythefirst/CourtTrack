import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { getSafePostgresErrorDetails, queryPostgres } from './postgres.js'

const scryptAsync = promisify(scrypt)
const PASSWORD_KEY_LENGTH = 32
const PASSWORD_SALT_BYTES = 16
const PASSWORD_COST = 16_384
const PASSWORD_BLOCK_SIZE = 8
const PASSWORD_PARALLELIZATION = 1
const PASSWORD_MAXMEM = 64 * 1024 * 1024
const EXPECTED_SALT_LENGTH = PASSWORD_SALT_BYTES
const SESSION_SECRET_BYTES = 32
const DEFAULT_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u

export class AuthStorageError extends Error {
  constructor(code, message, postgresCode) {
    super(message)
    this.name = 'AuthStorageError'
    this.code = code
    if (postgresCode) this.postgresCode = postgresCode
  }
}

export class AuthInputError extends AuthStorageError {
  constructor(message) {
    super('INVALID_INPUT', message)
    this.name = 'AuthInputError'
  }
}

function wrapStorageError(code, message, error) {
  return new AuthStorageError(code, message, getSafePostgresErrorDetails(error).postgresCode)
}

function assertCreatedUser(result) {
  const user = result?.rows?.[0]
  if (!user || typeof user.id !== 'string' || typeof user.email !== 'string') {
    throw new AuthStorageError('USER_CREATE_FAILED', 'Unable to create the account.')
  }
  return user
}

export function normalizeEmail(email) {
  if (typeof email !== 'string') throw new TypeError('Email must be a string.')
  const normalized = email.trim().toLowerCase()
  if (!EMAIL_PATTERN.test(normalized) || normalized.length > 254) {
    throw new TypeError('Email is invalid.')
  }
  return normalized
}

function encode(buffer) {
  return buffer.toString('base64url')
}

function decode(value) {
  return Buffer.from(value, 'base64url')
}

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 1024) {
    throw new TypeError('Password must contain between 10 and 1024 characters.')
  }

  const salt = randomBytes(PASSWORD_SALT_BYTES)
  const derivedKey = await scryptAsync(password, salt, PASSWORD_KEY_LENGTH, {
    N: PASSWORD_COST,
    r: PASSWORD_BLOCK_SIZE,
    p: PASSWORD_PARALLELIZATION,
    maxmem: PASSWORD_MAXMEM,
  })
  return [
    'scrypt',
    PASSWORD_COST,
    PASSWORD_BLOCK_SIZE,
    PASSWORD_PARALLELIZATION,
    encode(salt),
    encode(derivedKey),
  ].join('$')
}

export async function verifyPassword(password, encodedHash) {
  if (typeof password !== 'string' || typeof encodedHash !== 'string') return false
  if (encodedHash.length > 256) return false

  const parts = encodedHash.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  if (![parts[1], parts[2], parts[3]].every((value) => /^\d+$/u.test(value))) return false
  if (![parts[4], parts[5]].every((value) => /^[A-Za-z0-9_-]+$/u.test(value))) return false

  const cost = Number(parts[1])
  const blockSize = Number(parts[2])
  const parallelization = Number(parts[3])
  if (![cost, blockSize, parallelization].every(Number.isSafeInteger)
    || cost !== PASSWORD_COST
    || blockSize !== PASSWORD_BLOCK_SIZE
    || parallelization !== PASSWORD_PARALLELIZATION) return false

  let salt
  let expectedKey
  try {
    salt = decode(parts[4])
    expectedKey = decode(parts[5])
  } catch {
    return false
  }
  if (salt.length !== EXPECTED_SALT_LENGTH || expectedKey.length !== PASSWORD_KEY_LENGTH) return false

  try {
    const actualKey = await scryptAsync(password, salt, expectedKey.length, {
      N: cost,
      r: blockSize,
      p: parallelization,
      maxmem: PASSWORD_MAXMEM,
    })
    return actualKey.length === expectedKey.length && timingSafeEqual(actualKey, expectedKey)
  } catch {
    return false
  }
}

export function hashSessionSecret(secret) {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new TypeError('A session secret is required.')
  }
  return createHash('sha256').update(secret, 'utf8').digest('hex')
}

export function verifyHashedSecret(secret, expectedHash) {
  if (typeof secret !== 'string' || typeof expectedHash !== 'string') return false
  let actual
  let expected
  try {
    actual = Buffer.from(hashSessionSecret(secret), 'hex')
    expected = Buffer.from(expectedHash, 'hex')
  } catch {
    return false
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function createPostgresAuthStorage(pool, {
  now = () => new Date(),
  sessionTtlSeconds = DEFAULT_SESSION_TTL_SECONDS,
} = {}) {
  if (!pool || typeof pool.query !== 'function') {
    throw new TypeError('A PostgreSQL pool is required.')
  }
  if (!Number.isSafeInteger(sessionTtlSeconds) || sessionTtlSeconds < 60) {
    throw new TypeError('Session TTL must be at least 60 seconds.')
  }

  return {
    verifyPassword,

    async createUser(email, password) {
      let normalizedEmail
      let passwordHash
      try {
        normalizedEmail = normalizeEmail(email)
        passwordHash = await hashPassword(password)
      } catch (error) {
        if (error instanceof TypeError) throw new AuthInputError(error.message)
        throw error
      }
      try {
        const result = await queryPostgres(pool,
          `INSERT INTO users (email, password_hash)
           VALUES ($1, $2)
           RETURNING id, email, created_at`,
          [normalizedEmail, passwordHash],
        )
        const user = assertCreatedUser(result)
        return { id: user.id, email: user.email, createdAt: user.created_at }
      } catch (error) {
        if (error?.code === '23505') {
          throw wrapStorageError('EMAIL_ALREADY_EXISTS', 'An account with this email already exists.', error)
        }
        throw wrapStorageError('USER_CREATE_FAILED', 'Unable to create the account.', error)
      }
    },

    async findUserByEmail(email) {
      const normalizedEmail = normalizeEmail(email)
      let result
      try {
        result = await queryPostgres(pool,
          `SELECT id, email, password_hash, created_at
           FROM users
           WHERE email = $1`,
          [normalizedEmail],
        )
      } catch (error) {
        throw wrapStorageError('USER_LOOKUP_FAILED', 'Unable to look up the account.', error)
      }
      const user = result.rows[0]
      if (!user) return null
      return {
        id: user.id,
        email: user.email,
        passwordHash: user.password_hash,
        createdAt: user.created_at,
      }
    },

    async createSession(userId) {
      if (typeof userId !== 'string' || userId.length === 0) {
        throw new TypeError('A userId is required.')
      }
      const sessionId = encode(randomBytes(SESSION_SECRET_BYTES))
      const csrfToken = encode(randomBytes(SESSION_SECRET_BYTES))
      const expiresAt = new Date(now().getTime() + sessionTtlSeconds * 1000)
      try {
        await queryPostgres(pool,
          `INSERT INTO sessions (id, user_id, expires_at, csrf_token_hash)
           VALUES ($1, $2, $3, $4)`,
          [hashSessionSecret(sessionId), userId, expiresAt, hashSessionSecret(csrfToken)],
        )
      } catch (error) {
        throw wrapStorageError('SESSION_CREATE_FAILED', 'Unable to create the session.', error)
      }
      return { sessionId, csrfToken, expiresAt }
    },

    async findSession(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return null
      const sessionHash = hashSessionSecret(sessionId)
      let result
      try {
        result = await queryPostgres(pool,
          `SELECT sessions.user_id, sessions.expires_at, sessions.csrf_token_hash, users.email
           FROM sessions
           INNER JOIN users ON users.id = sessions.user_id
           WHERE sessions.id = $1`,
          [sessionHash],
        )
      } catch (error) {
        throw wrapStorageError('SESSION_LOOKUP_FAILED', 'Unable to look up the session.', error)
      }
      const session = result.rows[0]
      if (!session) return null
      const expiresAt = new Date(session.expires_at)
      if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= now()) {
        try {
          await queryPostgres(pool, 'DELETE FROM sessions WHERE id = $1', [sessionHash])
        } catch (error) {
          throw wrapStorageError('SESSION_DELETE_FAILED', 'Unable to delete the expired session.', error)
        }
        return null
      }
      return {
        userId: session.user_id,
        email: session.email,
        expiresAt,
        csrfTokenHash: session.csrf_token_hash,
      }
    },

    async deleteSession(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return false
      let result
      try {
        result = await queryPostgres(pool,
          'DELETE FROM sessions WHERE id = $1',
          [hashSessionSecret(sessionId)],
        )
      } catch (error) {
        throw wrapStorageError('SESSION_DELETE_FAILED', 'Unable to delete the session.', error)
      }
      return result.rowCount > 0
    },

    verifyCsrfToken(session, csrfToken) {
      return Boolean(session?.csrfTokenHash)
        && verifyHashedSecret(csrfToken, session.csrfTokenHash)
    },
  }
}
