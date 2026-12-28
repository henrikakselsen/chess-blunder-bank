import { Chess } from 'chess.js'

/** The opening is the first 12 moves for each side. */
export const OPENING_PLIES = 24

/** Position key without the move counters, so that transpositions get the same key. */
export function fenKey(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(' ')
}

export type GameScore = 'win' | 'draw' | 'loss'

/** Score of a game for one player, from the PGN Result tag. */
export function scoreFromResult(
  result: string | undefined,
  color: 'white' | 'black',
): GameScore | null {
  if (result === '1/2-1/2') return 'draw'
  if (result === '1-0') return color === 'white' ? 'win' : 'loss'
  if (result === '0-1') return color === 'black' ? 'win' : 'loss'
  return null
}

export interface TreeGame {
  sans: string[]
  /** Score for the player that the tree is about. */
  score: GameScore
}

export interface MoveStats {
  san: string
  count: number
  wins: number
  draws: number
  losses: number
}

/** Position key → moves played from that position. */
export type PositionTree = Map<string, Map<string, MoveStats>>

export function buildPositionTree(games: TreeGame[], maxPlies = OPENING_PLIES): PositionTree {
  const tree: PositionTree = new Map()
  for (const game of games) {
    const chess = new Chess()
    for (const san of game.sans.slice(0, maxPlies)) {
      const key = fenKey(chess.fen())
      let played
      try {
        played = chess.move(san)
      } catch {
        break
      }
      if (!played) break
      let moves = tree.get(key)
      if (!moves) {
        moves = new Map()
        tree.set(key, moves)
      }
      let stats = moves.get(played.san)
      if (!stats) {
        stats = { san: played.san, count: 0, wins: 0, draws: 0, losses: 0 }
        moves.set(played.san, stats)
      }
      stats.count += 1
      if (game.score === 'win') stats.wins += 1
      else if (game.score === 'draw') stats.draws += 1
      else stats.losses += 1
    }
  }
  return tree
}

/** Moves from a position, the most frequent first. */
export function movesAt(tree: PositionTree, fen: string): MoveStats[] {
  const moves = tree.get(fenKey(fen))
  if (!moves) return []
  return [...moves.values()].sort((a, b) => b.count - a.count || a.san.localeCompare(b.san))
}

/** Score in percent: a win is 1 point, a draw is 0.5 points. */
export function scorePercent(stats: MoveStats): number {
  if (stats.count === 0) return 0
  return ((stats.wins + stats.draws / 2) / stats.count) * 100
}

/** Selects a move at random. A move that occurs more frequently has a higher chance. */
export function pickWeighted(
  moves: MoveStats[],
  random: () => number = Math.random,
): MoveStats | null {
  const total = moves.reduce((sum, m) => sum + m.count, 0)
  if (total <= 0) return null
  let target = random() * total
  for (const move of moves) {
    target -= move.count
    if (target < 0) return move
  }
  return moves[moves.length - 1] ?? null
}
