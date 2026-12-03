import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  ensureWorker,
  getEngineLoadStatus,
  subscribeEngineLoadStatus,
  type EngineLoadStatus,
} from './stockfishClient'

export type StockfishLoadState = 'loading' | 'ready' | 'error'

export function useStockfish(): StockfishLoadState {
  const [state, setState] = useState<StockfishLoadState>('loading')

  useEffect(() => {
    let cancelled = false
    ensureWorker()
      .then(() => {
        if (!cancelled) setState('ready')
      })
      .catch(() => {
        if (!cancelled) setState('error')
      })
    return () => {
      cancelled = true
    }
  }, [])

  return state
}

/** Load state and download progress of the engine. Does not start the engine. */
export function useEngineLoadStatus(): EngineLoadStatus {
  return useSyncExternalStore(subscribeEngineLoadStatus, getEngineLoadStatus, getEngineLoadStatus)
}
