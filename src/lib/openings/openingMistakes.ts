import { evalLossForPlayer } from '../engine/classifyMove'

export interface OpeningMistake {
  /** 1-based ply of the move. */
  ply: number
  fenBefore: string
  san: string
  /** White's perspective, in pawns. */
  evalBefore: number
  evalAfter: number
  lossPawns: number
}

/**
 * Finds the moves of one player where the eval drops by `thresholdPawns` or more.
 * `fens[i]` and `evals[i]` are the position and the eval (White's perspective) after ply i.
 * Index 0 is the start position. A move with no eval before or after it is counted as missing.
 */
export function findOpeningMistakes(params: {
  fens: string[]
  sans: string[]
  evals: (number | null)[]
  myColor: 'white' | 'black'
  thresholdPawns: number
}): { mistakes: OpeningMistake[]; missingEvals: number } {
  const { fens, sans, evals, myColor, thresholdPawns } = params
  const mistakes: OpeningMistake[] = []
  let missingEvals = 0
  for (let ply = 1; ply <= sans.length; ply++) {
    const mover = ply % 2 === 1 ? 'white' : 'black'
    if (mover !== myColor) continue
    const before = evals[ply - 1]
    const after = evals[ply]
    if (before == null || after == null) {
      missingEvals += 1
      continue
    }
    const lossPawns = evalLossForPlayer(before, after, myColor)
    if (lossPawns >= thresholdPawns) {
      mistakes.push({
        ply,
        fenBefore: fens[ply - 1]!,
        san: sans[ply - 1]!,
        evalBefore: before,
        evalAfter: after,
        lossPawns,
      })
    }
  }
  return { mistakes, missingEvals }
}

/** Plies where `myColor` moves, and the positions that need an eval for them. */
export function pliesNeedingEval(moveCount: number, myColor: 'white' | 'black'): number[] {
  const needed = new Set<number>()
  for (let ply = 1; ply <= moveCount; ply++) {
    const mover = ply % 2 === 1 ? 'white' : 'black'
    if (mover !== myColor) continue
    needed.add(ply - 1)
    needed.add(ply)
  }
  return [...needed].sort((a, b) => a - b)
}

export interface OpeningGameSummary {
  gameId: string
  lichessId?: string
  myColor: 'white' | 'black'
  eco: string
  openingName: string
  mistakes: { ply: number; san: string; lossPawns: number }[]
}

export interface OpeningGroup {
  key: string
  openingName: string
  eco: string
  myColor: 'white' | 'black'
  games: number
  gamesWithMistake: number
  mistakes: number
  avgLossPawns: number
  rows: OpeningGameSummary[]
}

export const UNKNOWN_OPENING = 'Unknown opening'

/** Groups games by opening name and colour. The groups with the most games come first. */
export function groupByOpening(rows: OpeningGameSummary[]): OpeningGroup[] {
  const groups = new Map<string, OpeningGroup>()
  for (const row of rows) {
    const name = row.openingName || UNKNOWN_OPENING
    const key = `${row.myColor}|${name}`
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        openingName: name,
        eco: row.eco,
        myColor: row.myColor,
        games: 0,
        gamesWithMistake: 0,
        mistakes: 0,
        avgLossPawns: 0,
        rows: [],
      }
      groups.set(key, group)
    }
    group.games += 1
    if (row.mistakes.length > 0) group.gamesWithMistake += 1
    group.mistakes += row.mistakes.length
    group.rows.push(row)
  }
  for (const group of groups.values()) {
    const losses = group.rows.flatMap((r) => r.mistakes.map((m) => m.lossPawns))
    group.avgLossPawns = losses.length ? losses.reduce((a, b) => a + b, 0) / losses.length : 0
  }
  return [...groups.values()].sort(
    (a, b) => b.games - a.games || b.mistakes - a.mistakes || a.openingName.localeCompare(b.openingName),
  )
}
