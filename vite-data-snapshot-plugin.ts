import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { Connect, Plugin } from 'vite'

const ENDPOINT = '/__data_snapshot'
const FILE_NAME = 'blunder-bank.json'

/**
 * The folder is outside the repository for two reasons. All worktrees use the same
 * file, and nobody can commit the data by mistake.
 */
export function snapshotDir(): string {
  return process.env.BLUNDER_BANK_DATA_DIR || path.join(os.homedir(), 'chess-blunder-bank-data')
}

function countGames(json: string): number {
  const games = (JSON.parse(json) as { tables?: { importedGames?: unknown } } | null)?.tables
    ?.importedGames
  if (!Array.isArray(games)) throw new Error('The snapshot has no importedGames table')
  return games.length
}

/**
 * Replaces the data file. If the new snapshot has fewer games, the function keeps a copy
 * of the old file. This protects the data when a different browser opens the app.
 */
export function writeSnapshot(dir: string, json: string, now = new Date()): void {
  const games = countGames(json)
  const file = path.join(dir, FILE_NAME)
  fs.mkdirSync(dir, { recursive: true })

  if (fs.existsSync(file)) {
    let oldGames = Infinity
    try {
      oldGames = countGames(fs.readFileSync(file, 'utf8'))
    } catch {
      // The old file is not readable as a snapshot. Keep a copy.
    }
    if (games < oldGames) {
      const stamp = now.toISOString().replace(/[:.]/g, '-')
      fs.copyFileSync(file, path.join(dir, `blunder-bank.backup-${stamp}.json`))
    }
  }

  // Rename is atomic, so a reader never sees a file that is only partly written.
  const temp = `${file}.tmp`
  fs.writeFileSync(temp, json, 'utf8')
  fs.renameSync(temp, file)
}

/** Only the app itself can write. Other web sites can also send requests to localhost. */
export function isFromApp(headers: IncomingMessage['headers']): boolean {
  if (!headers['content-type']?.startsWith('application/json')) return false
  try {
    const origin = new URL(headers.origin ?? '')
    return (
      origin.host === headers.host && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
    )
  } catch {
    return false
  }
}

function handleSnapshot(req: IncomingMessage, res: ServerResponse, next: Connect.NextFunction) {
  if (req.method !== 'POST') {
    next()
    return
  }
  if (!isFromApp(req.headers)) {
    res.statusCode = 403
    res.end()
    return
  }
  const chunks: Buffer[] = []
  req.on('data', (chunk: Buffer) => chunks.push(chunk))
  req.on('end', () => {
    try {
      writeSnapshot(snapshotDir(), Buffer.concat(chunks).toString('utf8'))
      res.statusCode = 204
      res.end()
    } catch (e) {
      res.statusCode = 500
      res.end(e instanceof Error ? e.message : 'snapshot write failed')
    }
  })
}

/** Dev and preview: saves the app data to a local file, so that other tools can read it. */
export function dataSnapshotPlugin(): Plugin {
  return {
    name: 'data-snapshot',
    configureServer(server) {
      server.middlewares.use(ENDPOINT, handleSnapshot)
    },
    configurePreviewServer(server) {
      server.middlewares.use(ENDPOINT, handleSnapshot)
    },
  }
}
