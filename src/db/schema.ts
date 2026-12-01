export interface ImportedGameRow {
  gameId: string
  importedAt: number
  /** Raw PGN for one game — stored at import. */
  pgn?: string
}

export type ImportMode = 'append' | 'update_duplicates' | 'replace_all'

export interface ImportBatchRow {
  id?: number
  importedAt: number
  username: string
  mode: ImportMode
  gamesSeen: number
  gamesImported: number
  gamesUpdated: number
  gamesSkippedDuplicate: number
  mistakesAdded: number
  matesAdded: number
  gamesFailed: number
  maxGames: number
  thresholdPawns: number
}

export interface MistakeRow {
  id?: number
  gameId: string
  fenBefore: string
  moveSan: string
  evalBefore: number
  evalAfter: number
  ply: number
  gameUrl: string
  comment: string
  reviewed: boolean
  reviewedAt?: number
  createdAt: number
  /** 'opening' when the opening analysis added the row. Import rows have no source. */
  source?: 'opening'
}

export interface TagRow {
  id?: number
  name: string
}

export interface MistakeTagRow {
  id?: number
  mistakeId: number
  tagId: number
}

export interface MissedMateRow {
  id?: number
  gameId: string
  fenBefore: string
  mateIn: 1 | 2
  myColor: 'white' | 'black'
  movePlayedSan: string
  /** SAN sequences: mate in 1 = one move; mate in 2 = [user, opponent, mate]. */
  solutionLines: string[][]
  ply: number
  gameUrl: string
  reviewed: boolean
  reviewedAt?: number
  createdAt: number
}

export type InstructiveKind = 'mistake' | 'mate'

/**
 * A star on a position that is "instructive". The row refers to the game and the ply,
 * not to the row id, so the star stays when the same game is imported again.
 */
export interface InstructiveMarkRow {
  id?: number
  kind: InstructiveKind
  gameId: string
  ply: number
  createdAt: number
}

/** A cached eval for one position. The key has no move counters. */
export interface EvalCacheRow {
  fenKey: string
  /** White's perspective, in pawns. */
  whitePov: number
  source: 'cloud' | 'stockfish'
  depth: number
  createdAt: number
}

/** The result of the opening analysis for one of your games. */
export interface OpeningGameRow {
  gameId: string
  /** The Lichess game id, also when `gameId` is an offline id. */
  lichessId?: string
  myColor: 'white' | 'black'
  eco: string
  openingName: string
  thresholdPawns: number
  /** Your moves in the opening that had no eval, also after cloud eval and Stockfish. */
  missingEvals: number
  mistakes: { ply: number; san: string; lossPawns: number }[]
  analysedAt: number
  /**
   * True when the analysis cannot use the game (not your game, another variant, or a PGN
   * that does not parse). The row stops the game from counting as new.
   */
  skipped?: boolean
}

/** A Lichess player that you prepare against. */
export interface OpponentRow {
  /** Lower-case username. */
  username: string
  displayName: string
  perfTypes: string[]
  gameCount: number
  fetchedAt: number
}

export interface OpponentGameRow {
  id?: number
  /** Lower-case username of the opponent. */
  opponent: string
  gameId: string
  color: 'white' | 'black'
  score: 'win' | 'draw' | 'loss'
  sans: string[]
  eco: string
  openingName: string
}
