import { useSyncExternalStore } from 'react'

/** Number of jobs that run now (engine searches, engine load, imports). */
let count = 0
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Mark the start of a job. Call the returned function one time when the job ends. */
export function beginBusy(): () => void {
  count += 1
  emit()
  let ended = false
  return () => {
    if (ended) return
    ended = true
    count -= 1
    emit()
  }
}

/** True while one or more jobs run. */
export function useIsBusy(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => count > 0,
    () => false,
  )
}
