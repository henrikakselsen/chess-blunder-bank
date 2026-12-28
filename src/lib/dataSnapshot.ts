import Dexie from 'dexie'
import { useSyncExternalStore } from 'react'
import { db } from '../db'
import { captureException } from './errorLog'
import { loadImportPreferences } from './importPreferences'

/** Wait for a quiet period, so that an import gives one snapshot and not one for each game. */
const QUIET_MS = 2000

/** Not in the snapshot: the app can get these rows again from Lichess or Stockfish. */
const SKIPPED_TABLES = new Set(['evalCache', 'opponents', 'opponentGames'])

export type SnapshotStatus = { state: 'idle' } | { state: 'saved'; at: Date } | { state: 'failed' }

let status: SnapshotStatus = { state: 'idle' }
const listeners = new Set<() => void>()

function setStatus(next: SnapshotStatus) {
  status = next
  for (const listener of listeners) listener()
}

async function readSnapshot() {
  const tables = db.tables.filter((t) => !SKIPPED_TABLES.has(t.name))
  return db.transaction('r', tables, async () => {
    const rows = await Promise.all(tables.map((t) => t.toArray()))
    return Object.fromEntries(tables.map((t, i) => [t.name, rows[i]!]))
  })
}

async function sendSnapshot(): Promise<void> {
  try {
    const tables = await readSnapshot()
    // An empty database must not replace a file that has data.
    if (tables.importedGames!.length === 0) return
    const now = new Date()
    const res = await fetch('/__data_snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        savedAt: now.toISOString(),
        dbVersion: db.verno,
        importPreferences: loadImportPreferences(),
        counts: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])),
        tables,
      }),
    })
    if (res.status !== 204) throw new Error(`HTTP ${res.status}: ${await res.text()}`)
    setStatus({ state: 'saved', at: now })
  } catch (e) {
    captureException('dataSnapshot', e)
    setStatus({ state: 'failed' })
  }
}

/** Saves the data to a local file now and after each change. See the README. */
export function startDataSnapshots(): void {
  // Only the local Vite server can write the file.
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return

  let timer: ReturnType<typeof setTimeout> | undefined
  let queue = Promise.resolve()
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      queue = queue.then(sendSnapshot)
    }, QUIET_MS)
  }
  Dexie.on('storagemutated', schedule)
  schedule()
}

export function useSnapshotStatus(): SnapshotStatus {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => status,
  )
}
