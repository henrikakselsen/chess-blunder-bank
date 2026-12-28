import { Chess } from 'chess.js'
import { db } from '../../db'
import { analyzeFen } from '../engine/stockfishClient'
import { CloudEvalRateLimitError, fetchCloudEval } from './cloudEval'
import { fenKey } from './positionTree'

const RATE_LIMIT_WAIT_MS = 60_000
/** A Stockfish eval in the cache is used for this time before cloud eval is tried again. */
const CLOUD_RETRY_MS = 7 * 24 * 60 * 60 * 1000

export interface EvalChainStats {
  cache: number
  cloud: number
  stockfish: number
  failed: number
}

export function emptyEvalStats(): EvalChainStats {
  return { cache: 0, cloud: 0, stockfish: 0, failed: 0 }
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      reject(new DOMException('Aborted', 'AbortError'))
    })
  })
}

/** Eval of a position that has no legal moves, or null. */
function terminalEval(fen: string): number | null {
  const chess = new Chess(fen)
  if (chess.isCheckmate()) return chess.turn() === 'w' ? -15 : 15
  if (chess.isDraw() || chess.isStalemate()) return 0
  return null
}

/**
 * Gets the eval for a position when the PGN has none: first the cache, then Lichess cloud eval,
 * then Stockfish in the browser. Requests run one at a time. If Lichess sends 429, the chain
 * waits 60 seconds one time. If it sends 429 again, it uses only Stockfish for the remaining positions.
 */
export class EvalChain {
  stats = emptyEvalStats()
  private cloudEnabled = true
  private readonly signal?: AbortSignal
  private readonly onWait?: (message: string | null) => void

  constructor(options: { signal?: AbortSignal; onWait?: (message: string | null) => void } = {}) {
    this.signal = options.signal
    this.onWait = options.onWait
  }

  async evalFor(fen: string): Promise<number | null> {
    const terminal = terminalEval(fen)
    if (terminal != null) return terminal

    const key = fenKey(fen)
    // A Stockfish eval in the cache is shallow. After CLOUD_RETRY_MS, try cloud eval again.
    const cached = await db.evalCache.get(key)
    const fresh = cached && (cached.source === 'cloud' || Date.now() - cached.createdAt < CLOUD_RETRY_MS)
    if (cached && (fresh || !this.cloudEnabled)) {
      this.stats.cache += 1
      return cached.whitePov
    }

    if (this.cloudEnabled) {
      const cloud = await this.cloud(fen)
      if (cloud) {
        await db.evalCache.put({ fenKey: key, whitePov: cloud.whitePov, source: 'cloud', depth: cloud.depth, createdAt: Date.now() })
        this.stats.cloud += 1
        return cloud.whitePov
      }
    }

    if (cached) {
      // Cloud eval has no eval for this position yet. Use the Stockfish eval, and wait before the next try.
      if (this.cloudEnabled) await db.evalCache.put({ ...cached, createdAt: Date.now() })
      this.stats.cache += 1
      return cached.whitePov
    }

    this.throwIfAborted()
    try {
      const analysis = await analyzeFen(fen)
      this.throwIfAborted()
      await db.evalCache.put({ fenKey: key, whitePov: analysis.whitePovPawns, source: 'stockfish', depth: analysis.depth, createdAt: Date.now() })
      this.stats.stockfish += 1
      return analysis.whitePovPawns
    } catch (e) {
      this.throwIfAborted()
      if (e instanceof Error && e.message === 'Search superseded') throw e
      this.stats.failed += 1
      return null
    }
  }

  private async cloud(fen: string) {
    for (let attempt = 0; attempt < 2; attempt++) {
      this.throwIfAborted()
      try {
        return await fetchCloudEval(fen, this.signal)
      } catch (e) {
        this.throwIfAborted()
        if (e instanceof CloudEvalRateLimitError && attempt === 0) {
          this.onWait?.('Lichess rate limit: the analysis waits 60 seconds.')
          await wait(RATE_LIMIT_WAIT_MS, this.signal)
          this.onWait?.(null)
          continue
        }
        // A second 429 or a network error: use Stockfish for the remaining positions.
        this.cloudEnabled = false
        return null
      }
    }
    return null
  }

  private throwIfAborted() {
    if (this.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  }
}
