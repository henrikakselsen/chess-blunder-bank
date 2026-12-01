import { parseGames } from '@mliebelt/pgn-parser'
import type { PgnMove, Tags } from '@mliebelt/pgn-types'
import { LICHESS_API_ORIGIN } from '../lichessApi'
import { extractLichessGameId, normalizeLichessUsername } from '../lichessUrl'
import { OPENING_PLIES, scoreFromResult, type GameScore } from './positionTree'

export type PerfType = 'bullet' | 'blitz' | 'rapid' | 'classical'

export const PERF_TYPES: PerfType[] = ['bullet', 'blitz', 'rapid', 'classical']

export const OPPONENT_MAX_GAMES = 300

export interface ParsedOpponentGame {
  gameId: string
  /** The colour of the opponent in this game. */
  color: 'white' | 'black'
  /** Score for the opponent. */
  score: GameScore
  /** The first moves of the game (SAN). */
  sans: string[]
  eco: string
  openingName: string
}

export function buildOpponentGamesUrl(
  username: string,
  perfTypes: PerfType[],
  origin = LICHESS_API_ORIGIN,
): string {
  const params = new URLSearchParams({
    max: String(OPPONENT_MAX_GAMES),
    tags: 'true',
    moves: 'true',
    evals: 'false',
    clocks: 'false',
    opening: 'true',
  })
  if (perfTypes.length > 0) params.set('perfType', perfTypes.join(','))
  return `${origin}/api/games/user/${encodeURIComponent(username.trim())}?${params}`
}

function tag(tags: Tags | undefined, key: string): string | undefined {
  const v = tags ? (tags as Record<string, unknown>)[key] : undefined
  return typeof v === 'string' ? v : undefined
}

export function sanFromPgnMove(m: PgnMove): string {
  return m.notation.notation.replace(/0-0-0/g, 'O-O-O').replace(/0-0/g, 'O-O')
}

/** Parses an export of the opponent's games. Games in other variants and unfinished games are skipped. */
export function parseOpponentGames(pgnText: string, username: string): ParsedOpponentGame[] {
  const me = normalizeLichessUsername(username)
  const out: ParsedOpponentGame[] = []
  for (const game of parseGames(pgnText)) {
    const tags = game.tags
    const variant = tag(tags, 'Variant')
    if (variant && variant !== 'Standard') continue
    const white = tag(tags, 'White')
    const black = tag(tags, 'Black')
    const color =
      white && normalizeLichessUsername(white) === me
        ? 'white'
        : black && normalizeLichessUsername(black) === me
          ? 'black'
          : null
    if (!color) continue
    const score = scoreFromResult(tag(tags, 'Result'), color)
    if (!score) continue
    // Lichess now sends Site as https://lichess.org/game/<id>. The GameId tag has the id.
    const gameId = tag(tags, 'GameId') ?? extractLichessGameId(tag(tags, 'Site'))
    if (!gameId) continue
    out.push({
      gameId,
      color,
      score,
      sans: game.moves.slice(0, OPENING_PLIES).map(sanFromPgnMove),
      eco: tag(tags, 'ECO') ?? '',
      openingName: tag(tags, 'Opening') ?? '',
    })
  }
  return out
}
