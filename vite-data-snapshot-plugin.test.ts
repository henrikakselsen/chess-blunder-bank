import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isFromApp, writeSnapshot } from './vite-data-snapshot-plugin'

const snapshot = (games: number) =>
  JSON.stringify({ tables: { importedGames: Array.from({ length: games }, (_, i) => ({ gameId: `g${i}` })) } })

describe('writeSnapshot', () => {
  let dir: string
  beforeEach(() => {
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'snapshot-')), 'data')
  })
  afterEach(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }))

  const current = () => fs.readFileSync(path.join(dir, 'blunder-bank.json'), 'utf8')

  it('creates the folder and replaces the file', () => {
    writeSnapshot(dir, snapshot(1))
    writeSnapshot(dir, snapshot(2))
    expect(current()).toBe(snapshot(2))
    expect(fs.readdirSync(dir)).toEqual(['blunder-bank.json'])
  })

  it('keeps a copy of the old file when the new snapshot has fewer games', () => {
    writeSnapshot(dir, snapshot(5))
    writeSnapshot(dir, snapshot(1))
    const backup = fs.readdirSync(dir).find((f) => f.includes('backup'))
    expect(fs.readFileSync(path.join(dir, backup!), 'utf8')).toBe(snapshot(5))
    expect(current()).toBe(snapshot(1))
  })

  it('does not change the file when the data is not a snapshot', () => {
    writeSnapshot(dir, snapshot(1))
    expect(() => writeSnapshot(dir, '{}')).toThrow()
    expect(() => writeSnapshot(dir, 'null')).toThrow()
    expect(current()).toBe(snapshot(1))
  })
})

describe('isFromApp', () => {
  const app = {
    host: 'localhost:5173',
    origin: 'http://localhost:5173',
    'content-type': 'application/json',
  }

  it('accepts the app and refuses other sites', () => {
    expect(isFromApp(app)).toBe(true)
    expect(isFromApp({ ...app, origin: 'https://example.com' })).toBe(false)
    expect(isFromApp({ ...app, origin: undefined })).toBe(false)
    expect(isFromApp({ ...app, 'content-type': 'text/plain' })).toBe(false)
    expect(isFromApp({ ...app, host: 'example.com', origin: 'http://example.com' })).toBe(false)
  })
})
