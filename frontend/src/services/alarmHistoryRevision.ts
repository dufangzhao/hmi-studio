import { useSyncExternalStore } from 'react'

// The drawer, banner and X6 widgets have separate React roots. Only a revision
// is shared. Each list keeps its own query, filters and workspace-scoped data.
let revision = 0
const listeners = new Set<() => void>()
export const alarmHistoryRevision = () => revision

export function invalidateAlarmHistory() {
  revision++
  for (const notify of listeners) notify()
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}

export function useAlarmHistoryRevision() {
  return useSyncExternalStore(subscribe, alarmHistoryRevision, alarmHistoryRevision)
}
