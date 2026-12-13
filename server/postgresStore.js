import { validateSavedStudentDocumentIds } from './studentMaterials.js'
import { acquirePostgresClient, queryPostgres } from './postgres.js'
import { validateTrackedCaseIds } from './trackedCases.js'

function assertUserId(userId) {
  if (typeof userId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(userId)) {
    throw new TypeError('A valid UUID userId is required.')
  }
  return userId
}

async function replaceUserList(pool, userId, table, column, values, validate) {
  const normalizedUserId = assertUserId(userId)
  const normalizedValues = validate(values)
  const client = await acquirePostgresClient(pool)
  try {
    await client.query('BEGIN')
    await client.query(`DELETE FROM ${table} WHERE user_id = $1`, [normalizedUserId])
    for (const value of normalizedValues) {
      await client.query(
        `INSERT INTO ${table} (user_id, ${column}) VALUES ($1, $2)`,
        [normalizedUserId, value],
      )
    }
    await client.query('COMMIT')
    return normalizedValues
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

async function readUserList(pool, userId, table, column) {
  const normalizedUserId = assertUserId(userId)
  const result = await queryPostgres(pool,
    `SELECT ${column} FROM ${table} WHERE user_id = $1 ORDER BY created_at, ${column}`,
    [normalizedUserId],
  )
  return result.rows.map((row) => row[column])
}

export function createPostgresStore(pool) {
  if (!pool || typeof pool.query !== 'function' || typeof pool.connect !== 'function') {
    throw new TypeError('A PostgreSQL pool is required.')
  }

  return {
    readTrackedCaseIds(userId) {
      return readUserList(pool, userId, 'tracked_cases', 'case_id')
    },

    writeTrackedCaseIds(userId, ids) {
      return replaceUserList(pool, userId, 'tracked_cases', 'case_id', ids, validateTrackedCaseIds)
    },

    readSavedStudentDocumentIds(userId) {
      return readUserList(pool, userId, 'saved_student_materials', 'document_id')
    },

    writeSavedStudentDocumentIds(userId, ids) {
      return replaceUserList(
        pool,
        userId,
        'saved_student_materials',
        'document_id',
        ids,
        validateSavedStudentDocumentIds,
      )
    },
  }
}
