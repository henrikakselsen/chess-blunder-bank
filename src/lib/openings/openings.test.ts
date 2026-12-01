import { Chess } from 'chess.js'
import { describe, expect, it } from 'vitest'
import { parseCloudEval } from './cloudEval'
import { findOpeningMistakes, groupByOpening, pliesNeedingEval } from './openingMistakes'
import { parseOpponentGames } from './opponentGames'
import {
  buildPositionTree,
  fenKey,
  movesAt,
  pickWeighted,
  scoreFromResult,
  scorePercent,
} from './positionTree'

function fensFor(sans: string[]): string[] {
  const chess = new Chess()
  const fens = [chess.fen()]
  for (const san of sans) {
    chess.move(san)
    fens.push(chess.fen())
  }
  return fens
}

describe('parseCloudEval', () => {
  it('reads cp from White’s perspective, also when Black is to move', () => {
    expect(parseCloudEval({ depth: 44, pvs: [{ moves: 'e8e7', cp: 348 }] })).toEqual({
      whitePov: 3.48,
      depth: 44,
    })
  })

  it('maps a mate to the PGN eval scale', () => {
    expect(parseCloudEval({ pvs: [{ mate: 1 }] })?.whitePov).toBeCloseTo(14.99)
    expect(parseCloudEval({ pvs: [{ mate: -3 }] })?.whitePov).toBeCloseTo(-14.97)
  })

  it('returns null when there is no line', () => {
    expect(parseCloudEval({ pvs: [] })).toBeNull()
    expect(parseCloudEval(null)).toBeNull()
  })
})

describe('findOpeningMistakes', () => {
  const sans = ['d4', 'd5', 'Bf4', 'c5', 'e3', 'Nc6']
  const fens = fensFor(sans)

  it('finds a drop for White and ignores Black’s moves', () => {
    // Black's 2...c5 drops the eval for Black. That is not a mistake for White.
    const evals = [0.2, 0.1, 0.3, 0.2, 2.5, 2.4, 2.4]
    const result = findOpeningMistakes({ fens, sans, evals, myColor: 'white', thresholdPawns: 1 })
    expect(result.mistakes).toEqual([])
    const bad = [0.2, 0.1, 0.3, 0.2, 0.2, -1.4, -1.3]
    const r2 = findOpeningMistakes({ fens, sans, evals: bad, myColor: 'white', thresholdPawns: 1 })
    expect(r2.mistakes.map((m) => [m.ply, m.san])).toEqual([[5, 'e3']])
    expect(r2.mistakes[0]!.lossPawns).toBeCloseTo(1.6)
    expect(r2.mistakes[0]!.fenBefore).toBe(fens[4])
  })

  it('counts a drop for Black from Black’s side', () => {
    const evals = [0.2, 0.1, 1.5, 0.3, 0.2, 0.2, 0.2]
    const r = findOpeningMistakes({ fens, sans, evals, myColor: 'black', thresholdPawns: 1 })
    expect(r.mistakes.map((m) => m.san)).toEqual(['d5'])
  })

  it('counts moves with no eval as missing', () => {
    const evals = [0.2, null, 0.3, null, 0.2, 0.2, 0.2]
    const r = findOpeningMistakes({ fens, sans, evals, myColor: 'white', thresholdPawns: 1 })
    expect(r.missingEvals).toBe(2)
  })

  it('lists the positions that need an eval', () => {
    expect(pliesNeedingEval(4, 'white')).toEqual([0, 1, 2, 3])
    expect(pliesNeedingEval(4, 'black')).toEqual([1, 2, 3, 4])
  })
})

describe('groupByOpening', () => {
  it('groups on name and colour and averages the loss', () => {
    const groups = groupByOpening([
      { gameId: 'a', myColor: 'white', eco: 'D02', openingName: 'London System', mistakes: [{ ply: 5, san: 'e3', lossPawns: 2 }] },
      { gameId: 'b', myColor: 'white', eco: 'D02', openingName: 'London System', mistakes: [{ ply: 7, san: 'Nf3', lossPawns: 4 }] },
      { gameId: 'c', myColor: 'white', eco: 'D02', openingName: 'London System', mistakes: [] },
      { gameId: 'd', myColor: 'black', eco: 'D02', openingName: 'London System', mistakes: [] },
      { gameId: 'e', myColor: 'black', eco: '', openingName: '', mistakes: [] },
    ])
    expect(groups[0]).toMatchObject({ openingName: 'London System', myColor: 'white', games: 3, gamesWithMistake: 2, mistakes: 2, avgLossPawns: 3 })
    expect(groups.map((g) => g.openingName)).toContain('Unknown opening')
  })
})

describe('position tree', () => {
  const games = [
    { sans: ['d4', 'd5', 'Bf4'], score: 'win' as const },
    { sans: ['d4', 'Nf6', 'Bf4'], score: 'loss' as const },
    { sans: ['d4', 'd5', 'Nf3'], score: 'draw' as const },
    { sans: ['e4', 'e5'], score: 'win' as const },
  ]
  const tree = buildPositionTree(games)

  it('counts moves and score at the start position', () => {
    const start = new Chess().fen()
    const moves = movesAt(tree, start)
    expect(moves.map((m) => [m.san, m.count])).toEqual([
      ['d4', 3],
      ['e4', 1],
    ])
    expect(scorePercent(moves[0]!)).toBeCloseTo(50)
  })

  it('ignores the move counters in the key', () => {
    expect(fenKey('8/8/8/8/8/8/8/K6k w - - 5 40')).toBe('8/8/8/8/8/8/8/K6k w - -')
  })

  it('picks moves in proportion to how often they occur', () => {
    const moves = movesAt(tree, new Chess().fen())
    expect(pickWeighted(moves, () => 0)?.san).toBe('d4')
    expect(pickWeighted(moves, () => 0.74)?.san).toBe('d4')
    expect(pickWeighted(moves, () => 0.76)?.san).toBe('e4')
    expect(pickWeighted([], () => 0)).toBeNull()
  })

  it('reads the score from the result', () => {
    expect(scoreFromResult('1-0', 'black')).toBe('loss')
    expect(scoreFromResult('0-1', 'black')).toBe('win')
    expect(scoreFromResult('*', 'white')).toBeNull()
  })
})

describe('parseOpponentGames', () => {
  const pgn = `[Event "Rated blitz game"]
[Site "https://lichess.org/abcdEFGH"]
[White "Fredric999"]
[Black "someone"]
[Result "1-0"]
[Variant "Standard"]
[ECO "D02"]
[Opening "London System"]

1. d4 d5 2. Bf4 Nf6 3. e3 1-0

[Event "Rated blitz game"]
[Site "https://lichess.org/game/ijklMNOP"]
[GameId "ijklMNOP"]
[White "other"]
[Black "fredric999"]
[Result "1/2-1/2"]
[Variant "Standard"]

1. e4 c5 1/2-1/2

[Event "Rated chess960 game"]
[Site "https://lichess.org/qrstUVWX"]
[White "Fredric999"]
[Black "x"]
[Result "0-1"]
[Variant "Chess960"]

1. e4 e5 0-1
`

  it('reads colour, score, moves and opening, and skips variants', () => {
    const games = parseOpponentGames(pgn, 'Fredric999')
    expect(games).toEqual([
      { gameId: 'abcdEFGH', color: 'white', score: 'win', sans: ['d4', 'd5', 'Bf4', 'Nf6', 'e3'], eco: 'D02', openingName: 'London System' },
      { gameId: 'ijklMNOP', color: 'black', score: 'draw', sans: ['e4', 'c5'], eco: '', openingName: '' },
    ])
  })
})

describe('getTimeControlTag', () => {
  it('reads the TimeControl tag from the parser output', async () => {
    const { parseGames } = await import('@mliebelt/pgn-parser')
    const { getTimeControlTag } = await import('../importPgn')
    const [game] = parseGames('[TimeControl "120+1"]\n\n1. e4 *')
    expect(getTimeControlTag(game!.tags)).toBe('120+1')
  })
})

describe('Lichess game ids', () => {
  it('reads the id from the old and the new Site format', async () => {
    const { extractLichessGameId, lichessGameIdFromTags } = await import('../lichessUrl')
    expect(extractLichessGameId('https://lichess.org/3wFYPCsM')).toBe('3wFYPCsM')
    expect(extractLichessGameId('https://lichess.org/game/3wFYPCsM')).toBe('3wFYPCsM')
    expect(extractLichessGameId('https://lichess.org/game/export/3wFYPCsM')).toBe('3wFYPCsM')
    expect(extractLichessGameId('https://example.com/abc')).toBeNull()
    expect(lichessGameIdFromTags('9iTWpJsw', 'https://lichess.org/game/3wFYPCsM')).toBe('9iTWpJsw')
    expect(lichessGameIdFromTags('?', 'https://lichess.org/game/3wFYPCsM')).toBe('3wFYPCsM')
  })

  it('plans the change of offline ids that have a Lichess id in the PGN', async () => {
    const { planGameIdMigration } = await import('../../db/migrateGameIds')
    const plan = planGameIdMigration([
      { gameId: 'offline-1', pgn: '[Site "https://lichess.org/game/3wFYPCsM"]\n[GameId "3wFYPCsM"]\n\n1. e4 *' },
      { gameId: 'offline-2', pgn: '[Site "https://lichess.org/abcdEFGH"]\n\n1. e4 *' },
      { gameId: 'offline-3', pgn: '[Event "OTB"]\n\n1. e4 *' },
      { gameId: 'offline-4' },
      { gameId: 'ijklMNOP', pgn: '[Site "https://lichess.org/game/ijklMNOP"]' },
    ])
    expect([...plan]).toEqual([
      ['offline-1', '3wFYPCsM'],
      ['offline-2', 'abcdEFGH'],
    ])
  })

  it('uses the game URL of a finding when the game has no PGN', async () => {
    const { planGameIdMigration } = await import('../../db/migrateGameIds')
    const plan = planGameIdMigration(
      [{ gameId: 'offline-4' }, { gameId: 'offline-5' }],
      [{ gameId: 'offline-4', gameUrl: 'https://lichess.org/game/9iTWpJsw' }],
    )
    expect([...plan]).toEqual([['offline-4', '9iTWpJsw']])
  })
})
