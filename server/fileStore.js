import { randomUUID } from 'node:crypto'
import {
  access,
  link,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateTrackedCaseIds } from './trackedCases.js'
import { validateSavedStudentDocumentIds } from './studentMaterials.js'

const DEFAULT_FILE_PATH = fileURLToPath(new URL('./data/tracked-cases.json', import.meta.url))
const MAX_FILE_SIZE = 16 * 1024

function serializeTrackedCaseIds(trackedCaseIds) {
  return `${JSON.stringify({ version: 1, trackedCaseIds }, null, 2)}\n`
}

function serializeStoreData(data) {
  return `${JSON.stringify({
    version: 1,
    trackedCaseIds: data.trackedCaseIds,
    savedStudentDocumentIds: data.savedStudentDocumentIds,
  }, null, 2)}\n`
}

async function removeTemporaryFile(filePath) {
  try {
    await unlink(filePath)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

async function writeAtomically(filePath, contents, { createOnly = false } = {}) {
  const temporaryPath = join(
    dirname(filePath),
    `.${basename(filePath)}.${randomUUID()}.tmp`,
  )
  let handle

  try {
    handle = await open(temporaryPath, 'wx', 0o600)
    await handle.writeFile(contents, 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined

    if (createOnly) {
      try {
        await link(temporaryPath, filePath)
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
    } else {
      await rename(temporaryPath, filePath)
    }
  } finally {
    if (handle) await handle.close()
    await removeTemporaryFile(temporaryPath)
  }
}

export function createFileStore(filePath = DEFAULT_FILE_PATH) {
  async function ensureFile() {
    const directory = dirname(filePath)
    await mkdir(directory, { recursive: true, mode: 0o700 })

    try {
      await access(filePath)
      return
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }

    await writeAtomically(filePath, serializeTrackedCaseIds([]), { createOnly: true })
  }

  async function readStoreData() {
    await ensureFile()

    const { size } = await stat(filePath)
    if (size > MAX_FILE_SIZE) {
      throw new Error('The local tracked-cases file exceeds the allowed size.')
    }

    let document
    try {
      document = JSON.parse(await readFile(filePath, 'utf8'))
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error('The local tracked-cases file contains invalid JSON.')
      }
      throw error
    }

    if (!document || document.version !== 1) {
      throw new Error('The local tracked-cases file has an unsupported format.')
    }

    try {
      const trackedCaseIds = validateTrackedCaseIds(document.trackedCaseIds)
      const savedStudentDocumentIds = validateSavedStudentDocumentIds(
        document.savedStudentDocumentIds === undefined ? [] : document.savedStudentDocumentIds,
      )
      return { trackedCaseIds, savedStudentDocumentIds }
    } catch {
      throw new Error('The local storage file contains invalid tracked or saved document IDs.')
    }
  }

  async function writeStoreData(data) {
    await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
    await writeAtomically(filePath, serializeStoreData(data))
  }

  return {
    async readTrackedCaseIds() {
      return (await readStoreData()).trackedCaseIds
    },

    async writeTrackedCaseIds(ids) {
      const trackedCaseIds = validateTrackedCaseIds(ids)
      const current = await readStoreData()
      await writeStoreData({ ...current, trackedCaseIds })
    },

    async readSavedStudentDocumentIds() {
      return (await readStoreData()).savedStudentDocumentIds
    },

    async writeSavedStudentDocumentIds(ids) {
      const savedStudentDocumentIds = validateSavedStudentDocumentIds(ids)
      const current = await readStoreData()
      await writeStoreData({ ...current, savedStudentDocumentIds })
    },
  }
}
