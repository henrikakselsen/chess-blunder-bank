import { LICHESS_API_ORIGIN } from '../lichessApi'

/** Lichess cloud eval sends 429 when there are too many requests. */
export class CloudEvalRateLimitError extends Error {
  constructor() {
    super('Lichess cloud eval rate limit (HTTP 429).')
    this.name = 'CloudEvalRateLimitError'
  }
}

interface CloudEvalPv {
  cp?: number
  mate?: number
}

/**
 * Converts a Lichess cloud eval response to pawns from White's perspective.
 * Lichess gives `cp` and `mate` from White's perspective. A mate uses the same scale as
 * `parseEvalToNumber` in `eval.ts`.
 */
export function parseCloudEval(json: unknown): { whitePov: number; depth: number } | null {
  if (!json || typeof json !== 'object') return null
  const data = json as { pvs?: CloudEvalPv[]; depth?: number }
  const pv = data.pvs?.[0]
  if (!pv) return null
  const depth = typeof data.depth === 'number' ? data.depth : 0
  if (typeof pv.cp === 'number') return { whitePov: pv.cp / 100, depth }
  if (typeof pv.mate === 'number' && pv.mate !== 0) {
    const n = Math.abs(pv.mate)
    return { whitePov: pv.mate > 0 ? 15 - n * 0.01 : -15 + n * 0.01, depth }
  }
  return null
}

export function cloudEvalUrl(fen: string, origin = LICHESS_API_ORIGIN): string {
  return `${origin}/api/cloud-eval?${new URLSearchParams({ fen })}`
}

async function requestCloudEval(url: string, signal?: AbortSignal) {
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } })
  if (res.status === 404) return null
  if (res.status === 429) throw new CloudEvalRateLimitError()
  if (!res.ok) throw new Error(`Cloud eval: HTTP ${res.status}`)
  return parseCloudEval(await res.json())
}

/** Returns null when Lichess has no cloud eval for the position. */
export async function fetchCloudEval(
  fen: string,
  signal?: AbortSignal,
): Promise<{ whitePov: number; depth: number } | null> {
  try {
    return await requestCloudEval(cloudEvalUrl(fen), signal)
  } catch (e) {
    // In dev, use the /lichess proxy if the browser blocks the direct request (CORS).
    const blocked = e instanceof TypeError && !import.meta.env.PROD
    if (!blocked || signal?.aborted) throw e
    return await requestCloudEval(cloudEvalUrl(fen, '/lichess'), signal)
  }
}
