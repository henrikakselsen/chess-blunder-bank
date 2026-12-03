import { LICHESS_API_ORIGIN } from './lichessApi'

/** Lichess analysis board URL from FEN (spaces replaced with underscores). */
export function lichessAnalysisUrl(fen: string): string {
  const path = fen.trim().replace(/\s+/g, '_')
  return `https://lichess.org/analysis/${path}`
}

/**
 * Lichess "Play with the computer" dialog that starts from this FEN.
 * This is the same target as "Continue from here" on the Lichess analysis board.
 */
export function lichessPlayVsComputerUrl(fen: string): string {
  return `https://lichess.org/?fen=${encodeURIComponent(fen.trim())}#ai`
}

/**
 * The 8-character Lichess game id from a Site tag or a game URL. Lichess sends Site as
 * https://lichess.org/game/<id> now. Older exports use https://lichess.org/<id>.
 */
export function extractLichessGameId(site: string | undefined): string | null {
  if (!site) return null
  const m = site.match(/lichess\.org\/(?:embed\/)?(?:game\/)?(?:export\/)?([a-zA-Z0-9]{8})\b/i)
  return m?.[1] ?? null
}

/** The Lichess game id from the GameId tag, or else from the Site tag. */
export function lichessGameIdFromTags(gameIdTag: string | undefined, site: string | undefined): string | null {
  if (gameIdTag && /^[a-zA-Z0-9]{8}$/.test(gameIdTag)) return gameIdTag
  return extractLichessGameId(site)
}

/** The Lichess game id from the raw PGN text of one game, or null. */
export function lichessGameIdFromPgnText(pgn: string): string | null {
  const gameIdTag = pgn.match(/^\[GameId "([^"]*)"\]/m)?.[1]
  const site = pgn.match(/^\[Site "([^"]*)"\]/m)?.[1]
  return lichessGameIdFromTags(gameIdTag, site)
}

export function normalizeLichessUsername(name: string): string {
  return name.trim().toLowerCase()
}

export interface LichessGamesQuery {
  username: string
  max: number
  tags: boolean
  evals: boolean
  analysed: boolean
  clocks: boolean
  opening: boolean
}

/**
 * Export URL for GET /api/games/user/{username}.
 * Uses lichess.org directly so production builds work (static hosts have no /lichess proxy).
 * The browser sends a normal User-Agent, which Lichess requires (anonymous curl without UA gets 404).
 */
export function buildLichessGamesUrl(query: LichessGamesQuery): string {
  const username = encodeURIComponent(query.username.trim())
  const params = new URLSearchParams({
    tags: String(query.tags),
    evals: String(query.evals),
    analysed: String(query.analysed),
    clocks: String(query.clocks),
    opening: String(query.opening),
    max: String(query.max),
  })
  return `${LICHESS_API_ORIGIN}/api/games/user/${username}?${params}`
}

/** Same path via the Vite dev/preview proxy (adds app User-Agent server-side). */
export function buildLichessGamesProxyUrl(query: LichessGamesQuery): string {
  const direct = buildLichessGamesUrl(query)
  return direct.replace(LICHESS_API_ORIGIN, '/lichess')
}
