import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineAnalysis } from './types'

const analyzeFenMock = vi.fn<(fen: string) => Promise<EngineAnalysis>>()

vi.mock('./stockfishClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./stockfishClient')>()
  return { ...actual, analyzeFen: (fen: string) => analyzeFenMock(fen) }
})

const { analyzeReviewMove } = await import('./reviewMoveAnalysis')
const { buildReviewVerdict } = await import('./classifyMove')

/** Position after 1.Nc3 d5 (White to move). The engine's best move is Ne4. */
const FEN_AFTER_D5 = 'rnbqkbnr/ppp1pppp/8/3p4/8/2N5/PPPPPPPP/R1BQKBNR w KQkq d6 0 2'

function analysis(whitePovPawns: number, bestMoveUci: string | null): EngineAnalysis {
  return {
    whitePovPawns,
    bestMoveUci,
    depth: 12,
    lines: [{ rank: 1, whitePovPawns, pvUci: bestMoveUci ? [bestMoveUci] : [], depth: 12 }],
  }
}

describe('analyzeReviewMove', () => {
  beforeEach(() => {
    analyzeFenMock.mockReset()
  })

  it('gives "best" with no loss when the user plays the engine best move', async () => {
    // The root search names Ne4. Later searches of the position after Ne4 give
    // different values, as a time-limited search can do.
    const values = [0.2, -0.19]
    analyzeFenMock.mockImplementation(async (fen) =>
      fen === FEN_AFTER_D5 ? analysis(0.2, 'c3e4') : analysis(values.shift() ?? 0, null),
    )

    const verdict = await analyzeReviewMove({
      fenBefore: FEN_AFTER_D5,
      from: 'c3',
      to: 'e4',
      blunderSan: 'Nb5',
      blunderThresholdPawns: 2,
    })

    expect(verdict.quality).toBe('best')
    expect(verdict.lossPawns).toBe(0)
    expect(verdict.userMoveSan).toBe('Ne4')
    expect(verdict.message).not.toContain('Best was')
  })

  it('still names the best move when the user plays a different move', async () => {
    analyzeFenMock.mockImplementation(async (fen) => {
      if (fen === FEN_AFTER_D5) return analysis(0.2, 'c3e4')
      // Position after Ne4 keeps the value; the position after a3 loses 0.4 pawns.
      return fen.includes('/4N3/') ? analysis(0.2, null) : analysis(-0.2, null)
    })

    const verdict = await analyzeReviewMove({
      fenBefore: FEN_AFTER_D5,
      from: 'a2',
      to: 'a3',
      blunderSan: 'Nb5',
      blunderThresholdPawns: 2,
    })

    expect(verdict.quality).toBe('good')
    expect(verdict.bestMoveSan).toBe('Ne4')
    expect(verdict.message).toContain('Best was Ne4.')
  })
})

describe('buildReviewVerdict', () => {
  it('does not say "Best was" the move that the user played', () => {
    const verdict = buildReviewVerdict({
      quality: 'good',
      lossPawns: 0.39,
      bestMoveSan: 'Ne4',
      userMoveSan: 'Ne4',
    })
    expect(verdict.message).not.toContain('Best was')
  })
})
