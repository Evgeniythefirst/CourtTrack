export async function verifyPostgresConnection(pool) {
  if (!pool || typeof pool.query !== 'function') {
    throw new TypeError('A PostgreSQL pool is required.')
  }

  try {
    await pool.query('SELECT 1')
  } catch {
    throw new Error('CourtTrack PostgreSQL connection check failed.')
  }
}
