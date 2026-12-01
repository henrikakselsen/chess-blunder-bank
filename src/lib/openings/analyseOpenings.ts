import { parseGames } from '@mliebelt/pgn-parser'
import type { Tags } from '@mliebelt/pgn-types'
import { Chess } from 'chess.js'
import { db } from '../../db'
import type { MistakeRow, OpeningGameRow } from '../../db/schema'
import { getOrCreateTagByName } from '../../db/tags'
import { getEvalFromMove } from '../eval'
import { lichessGameIdFromTags, normalizeLichessUsername } from '../lichessUrl'
import { EvalChain, type EvalChainStats } from './evalChain'
import { findOpeningMistakes, pliesNeedingEval } from './openingMistakes'
import { sanFromPgnMove } from './opponentGames'
import { OPENING_PLIES } from './positionTree'

export const OPENING_TAG = 'opening'

export interface AnalyseOpeningsProgress {
  current: number
  total: number
}

export interface AnalyseOpeningsResult {
  gamesAnalysed: number
  gamesSkipped: number
  gamesFailed: number
  mistakesFound: number
  mistakesAdded: number
  missingEvals: number
  evals: EvalChainStats
}

function tag(tags: Tags | undefined, key: string): string | undefined {
  const v = tags ? (tags as Record<string, unknown>)[key] : undefined
  return typeof v === 'string' ? v : undefined
}

function lichessIdFromTags(tags: Tags | undefined, gameId: string): string | undefined {
  const id = lichessGameIdFromTags(tag(tags, 'GameId'), tag(tags, 'Site'))
  if (id) return id
  return gameId.startsWith('offline-') ? undefined : gameId
}

/** Stores a row for a game that the analysis cannot use, so it does not count as new. */
async function markSkipped(gameId: string, thresholdPawns: number): Promise<void> {
  await db.openingGames.put({
    gameId,
    myColor: 'white',
    eco: '',
    openingName: '',
    thresholdPawns,
    missingEvals: 0,
    mistakes: [],
    analysedAt: Date.now(),
    skipped: true,
  })
}

/**
 * Runs the opening analysis on your imported games. By default only games that have no
 * analysis yet, or an analysis with another threshold, are analysed.
 */
export async function analyseOpenings(params: {
  username: string
  thresholdPawns: number
  all: boolean
  signal?: AbortSignal
  onProgress?: (p: AnalyseOpeningsProgress) => void
  onWait?: (message: string | null) => void
}): Promise<AnalyseOpeningsResult> {
  const { username, thresholdPawns, all, signal, onProgress, onWait } = params
  const me = normalizeLichessUsername(username)
  const chain = new EvalChain({ signal, onWait })
  const result: AnalyseOpeningsResult = {
    gamesAnalysed: 0,
    gamesSkipped: 0,
    gamesFailed: 0,
    mistakesFound: 0,
    mistakesAdded: 0,
    missingEvals: 0,
    evals: chain.stats,
  }

  const games = await db.importedGames.toArray()
  const done = new Map((await db.openingGames.toArray()).map((r) => [r.gameId, r]))
  const todo = games.filter((g) => {
    if (!g.pgn) return false
    const previous = done.get(g.gameId)
    return all || !previous || previous.thresholdPawns !== thresholdPawns
  })
  result.gamesSkipped = games.length - todo.length
  const tagId = await getOrCreateTagByName(OPENING_TAG)

  for (let i = 0; i < todo.length; i++) {
    if (signal?.aborted) break
    onProgress?.({ current: i, total: todo.length })
    const game = todo[i]!
    let parsed
    try {
      parsed = parseGames(game.pgn!)[0]
    } catch {
      result.gamesFailed += 1
      await markSkipped(game.gameId, thresholdPawns)
      continue
    }
    if (!parsed) {
      result.gamesFailed += 1
      await markSkipped(game.gameId, thresholdPawns)
      continue
    }
    const tags = parsed.tags
    const variant = tag(tags, 'Variant')
    if (variant && variant !== 'Standard') {
      result.gamesSkipped += 1
      await markSkipped(game.gameId, thresholdPawns)
      continue
    }
    const white = tag(tags, 'White')
    const myColor =
      white && normalizeLichessUsername(white) === me
        ? 'white'
        : normalizeLichessUsername(tag(tags, 'Black') ?? '') === me
          ? 'black'
          : null
    if (!myColor) {
      result.gamesSkipped += 1
      await markSkipped(game.gameId, thresholdPawns)
      continue
    }

    const moves = parsed.moves.slice(0, OPENING_PLIES)
    const chess = new Chess()
    const fens = [chess.fen()]
    const sans: string[] = []
    const evals: (number | null)[] = [null]
    try {
      for (const move of moves) {
        const played = chess.move(sanFromPgnMove(move))
        sans.push(played.san)
        fens.push(chess.fen())
        evals.push(getEvalFromMove(move))
      }
    } catch {
      result.gamesFailed += 1
      await markSkipped(game.gameId, thresholdPawns)
      continue
    }

    for (const index of pliesNeedingEval(sans.length, myColor)) {
      if (evals[index] == null) {
        evals[index] = await chain.evalFor(fens[index]!)
      }
    }
    if (signal?.aborted) break

    const { mistakes, missingEvals } = findOpeningMistakes({ fens, sans, evals, myColor, thresholdPawns })
    result.mistakesFound += mistakes.length
    result.missingEvals += missingEvals

    const lichessId = lichessIdFromTags(tags, game.gameId)
    const row: OpeningGameRow = {
      gameId: game.gameId,
      lichessId,
      myColor,
      eco: tag(tags, 'ECO') ?? '',
      openingName: tag(tags, 'Opening') ?? '',
      thresholdPawns,
      missingEvals,
      mistakes: mistakes.map((m) => ({ ply: m.ply, san: m.san, lossPawns: m.lossPawns })),
      analysedAt: Date.now(),
    }

    await db.transaction('rw', db.mistakes, db.mistakeTags, db.openingGames, async () => {
      // Remove rows that an earlier opening analysis added and that are not mistakes now.
      // Rows that stay keep their notes, review state and tags. Import rows always stay.
      const plies = new Set(mistakes.map((m) => m.ply))
      const old = await db.mistakes
        .where('gameId')
        .equals(game.gameId)
        .filter((m) => m.source === 'opening' && !plies.has(m.ply))
        .toArray()
      for (const m of old) {
        await db.mistakeTags.where('mistakeId').equals(m.id!).delete()
        await db.mistakes.delete(m.id!)
      }
      // Remove the opening tag from import rows. The loop below adds it again where it applies.
      const importRows = await db.mistakes.where('gameId').equals(game.gameId).toArray()
      for (const m of importRows) {
        await db.mistakeTags.where('[mistakeId+tagId]').equals([m.id!, tagId]).delete()
      }
      for (const m of mistakes) {
        let id = (await db.mistakes.where('gameId').equals(game.gameId).filter((r) => r.ply === m.ply).first())?.id
        if (id == null) {
          const added: MistakeRow = {
            gameId: game.gameId,
            fenBefore: m.fenBefore,
            moveSan: m.san,
            evalBefore: m.evalBefore,
            evalAfter: m.evalAfter,
            ply: m.ply,
            gameUrl: lichessId ? `https://lichess.org/${lichessId}` : '',
            comment: '',
            reviewed: false,
            createdAt: Date.now(),
            source: 'opening',
          }
          id = (await db.mistakes.add(added)) as number
          result.mistakesAdded += 1
        }
        const linked = await db.mistakeTags.where('[mistakeId+tagId]').equals([id, tagId]).first()
        if (!linked) await db.mistakeTags.add({ mistakeId: id, tagId })
      }
      await db.openingGames.put(row)
    })
    result.gamesAnalysed += 1
  }
  onProgress?.({ current: todo.length, total: todo.length })
  return result
}
