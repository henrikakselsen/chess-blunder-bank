/**
 * Parse one or more PGN games, skip non-standard variants and already-imported Lichess games,
 * persist blunders and missed mates for the configured user in one pass.
 */
import { parseGames } from '@mliebelt/pgn-parser'
import type { Tags } from '@mliebelt/pgn-types'
import { db } from '../db'
import type { ImportBatchRow, ImportMode, MistakeRow, MissedMateRow } from '../db/schema'
import { clearAllGameData, deleteGameFindings } from './deleteGameFindings'
import { detectMistakesInGame } from './detectMistakes'
import { detectMissedMatesInGame } from './detectMissedMates'
import { captureException } from './errorLog'
import { stableOfflineGameId } from './gameId'
import { lichessGameIdFromTags, normalizeLichessUsername } from './lichessUrl'
import { splitPgnGames } from './splitPgn'
import {
  defaultMinTimeControl,
  meetsMinTimeControl,
  type MinTimeControl,
} from './timeControl'

export interface ImportResult {
  gamesSeen: number
  gamesSkippedVariant: number
  gamesSkippedTimeControl: number
  gamesSkippedNotYou: number
  gamesImported: number
  gamesUpdated: number
  gamesSkippedDuplicate: number
  mistakesAdded: number
  matesAdded: number
  gamesFailed: number
  parseFailed: boolean
}

export type ImportProgressPhase = 'parse' | 'process'

export interface ImportProgress {
  phase: ImportProgressPhase
  current: number
  total: number
}

export interface ImportMeta {
  username: string
  maxGames: number
  thresholdPawns: number
}

export interface ImportPgnOptions {
  mode: ImportMode
  importMeta: ImportMeta
  /** When set, games faster than this clock are not analysed or stored. */
  minTimeControl?: MinTimeControl | null
  onProgress?: (progress: ImportProgress) => void
}

async function yieldToUi(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
}

function getTag(tags: Tags | undefined, key: string): string | undefined {
  if (!tags) return undefined
  const v = (tags as Record<string, unknown>)[key]
  return typeof v === 'string' ? v : undefined
}

/**
 * The raw TimeControl tag, for example "120+1". The PGN parser gives this tag as an
 * array of objects with a `value`, not as a string.
 */
export function getTimeControlTag(tags: Tags | undefined): string | undefined {
  const v = tags ? (tags as Record<string, unknown>).TimeControl : undefined
  if (typeof v === 'string') return v
  if (Array.isArray(v)) {
    const first = v[0] as { value?: unknown } | undefined
    if (typeof first?.value === 'string') return first.value
  }
  return undefined
}

function isStandardChess(tags: Tags | undefined): boolean {
  const v = getTag(tags, 'Variant')
  if (!v || v === '' || v === 'Standard') return true
  return false
}

function resolveMyColor(
  tags: Tags | undefined,
  username: string,
): 'white' | 'black' | null {
  const w = getTag(tags, 'White')
  const b = getTag(tags, 'Black')
  const u = normalizeLichessUsername(username)
  if (w && normalizeLichessUsername(w) === u) return 'white'
  if (b && normalizeLichessUsername(b) === u) return 'black'
  return null
}

function lichessIdFromTags(tags: Tags | undefined): string | null {
  return lichessGameIdFromTags(getTag(tags, 'GameId'), getTag(tags, 'Site'))
}

function gameUrlFromTags(tags: Tags | undefined): string {
  const id = lichessIdFromTags(tags)
  if (id) return `https://lichess.org/${id}`
  const site = getTag(tags, 'Site')
  return site?.includes('lichess.org') ? site : ''
}

async function persistGameFindings(
  gameId: string,
  gamePgn: string | undefined,
  gameUrl: string,
  detectedMistakes: ReturnType<typeof detectMistakesInGame>,
  detectedMates: ReturnType<typeof detectMissedMatesInGame>,
  now: number,
  result: ImportResult,
): Promise<void> {
  await db.transaction(
    'rw',
    db.importedGames,
    db.mistakes,
    db.missedMates,
    async () => {
      await db.importedGames.put({
        gameId,
        importedAt: now,
        pgn: gamePgn,
      })

      for (const d of detectedMistakes) {
        const row: MistakeRow = {
          gameId,
          fenBefore: d.fenBefore,
          moveSan: d.moveSan,
          evalBefore: d.evalBefore,
          evalAfter: d.evalAfter,
          ply: d.ply,
          gameUrl,
          comment: '',
          reviewed: false,
          createdAt: now,
        }
        await db.mistakes.add(row)
        result.mistakesAdded += 1
      }

      for (const d of detectedMates) {
        const row: MissedMateRow = {
          gameId,
          fenBefore: d.fenBefore,
          mateIn: d.mateIn,
          myColor: d.myColor,
          movePlayedSan: d.movePlayedSan,
          solutionLines: d.solutionLines,
          ply: d.ply,
          gameUrl,
          reviewed: false,
          createdAt: now,
        }
        await db.missedMates.add(row)
        result.matesAdded += 1
      }
    },
  )
}

export async function importPgnText(
  pgnText: string,
  username: string,
  thresholdPawns: number,
  options: ImportPgnOptions,
): Promise<ImportResult> {
  const { mode, importMeta, onProgress, minTimeControl = defaultMinTimeControl } =
    options
  const result: ImportResult = {
    gamesSeen: 0,
    gamesSkippedVariant: 0,
    gamesSkippedTimeControl: 0,
    gamesSkippedNotYou: 0,
    gamesImported: 0,
    gamesUpdated: 0,
    gamesSkippedDuplicate: 0,
    mistakesAdded: 0,
    matesAdded: 0,
    gamesFailed: 0,
    parseFailed: false,
  }

  let trees: ReturnType<typeof parseGames>
  try {
    onProgress?.({ phase: 'parse', current: 0, total: 1 })
    trees = parseGames(pgnText)
    onProgress?.({ phase: 'parse', current: 1, total: 1 })
    await yieldToUi()
  } catch (e) {
    result.parseFailed = true
    captureException('import.parse', e)
    return result
  }

  if (mode === 'replace_all') {
    await clearAllGameData()
  }

  const now = Date.now()
  const gamePgns = splitPgnGames(pgnText)
  const totalGames = trees.length

  for (let i = 0; i < trees.length; i++) {
    const tree = trees[i]!
    result.gamesSeen += 1
    const tags = tree.tags
    const gamePgn = gamePgns.length === trees.length ? gamePgns[i] : undefined

    onProgress?.({ phase: 'process', current: i, total: totalGames })

    if (!isStandardChess(tags)) {
      result.gamesSkippedVariant += 1
      await yieldToUi()
      continue
    }

    const myColor = resolveMyColor(tags, username)
    if (!myColor) {
      result.gamesSkippedNotYou += 1
      await yieldToUi()
      continue
    }

    if (
      minTimeControl != null &&
      !meetsMinTimeControl(getTimeControlTag(tags), minTimeControl)
    ) {
      result.gamesSkippedTimeControl += 1
      await yieldToUi()
      continue
    }

    const gameId = lichessIdFromTags(tags) ?? stableOfflineGameId(tags, tree.moves.length)

    const existing = await db.importedGames.get(gameId)
    if (existing && mode === 'append') {
      result.gamesSkippedDuplicate += 1
      await yieldToUi()
      continue
    }

    const gameUrl = gameUrlFromTags(tags)
    const isUpdate = Boolean(existing) && mode === 'update_duplicates'

    let detectedMistakes
    let detectedMates
    try {
      detectedMistakes = detectMistakesInGame(
        tree.moves,
        myColor,
        thresholdPawns,
      )
      detectedMates = detectMissedMatesInGame(tree.moves, myColor)
    } catch (e) {
      result.gamesFailed += 1
      captureException('import.game', e, {
        gameId,
        extra: {
          myColor,
          moves: tree.moves.length,
          white: getTag(tags, 'White'),
          black: getTag(tags, 'Black'),
        },
      })
      await yieldToUi()
      continue
    }

    if (isUpdate) {
      await deleteGameFindings(gameId)
    }

    await persistGameFindings(
      gameId,
      gamePgn,
      gameUrl,
      detectedMistakes,
      detectedMates,
      now,
      result,
    )

    if (isUpdate) {
      result.gamesUpdated += 1
    } else {
      result.gamesImported += 1
    }

    onProgress?.({ phase: 'process', current: i + 1, total: totalGames })
    await yieldToUi()
  }

  if (!result.parseFailed && result.gamesSeen > 0) {
    const batch: ImportBatchRow = {
      importedAt: now,
      username: importMeta.username,
      mode,
      gamesSeen: result.gamesSeen,
      gamesImported: result.gamesImported,
      gamesUpdated: result.gamesUpdated,
      gamesSkippedDuplicate: result.gamesSkippedDuplicate,
      mistakesAdded: result.mistakesAdded,
      matesAdded: result.matesAdded,
      gamesFailed: result.gamesFailed,
      maxGames: importMeta.maxGames,
      thresholdPawns: importMeta.thresholdPawns,
    }
    await db.importBatches.add(batch)
  }

  return result
}
