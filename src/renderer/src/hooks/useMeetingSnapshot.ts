import { useCallback, useEffect, useRef, useState } from 'react'
import { toDateKey } from '../lib/dueDate'
import type { MeetingSnapshot } from '../lib/meetingChanges'
import { serverNow } from '../lib/serverClock'

/**
 * 「前回から」に出す材料を読む。最初の画面を見ているあいだ（active）だけ、変更に合わせて読み直す。
 * through が null なら（まだ始まっていない定例）、読んだ時刻までの変更を出す
 */
export function useMeetingSnapshot(since: number, through: number | null, active: boolean): { snapshot: MeetingSnapshot | null; failed: boolean; retry: () => void } {
  const [state, setState] = useState<{ snapshot: MeetingSnapshot | null; failed: boolean }>({ snapshot: null, failed: false })
  const requestRef = useRef(0)
  const load = useCallback(() => {
    const request = ++requestRef.current
    const until = through ?? serverNow()
    Promise.all([
      window.api.todoGetAll(),
      window.api.todoChangeGetByRange(toDateKey(new Date(since)), toDateKey(new Date(until))),
      window.api.progressNoteGetOpenDiscussions()
    ]).then(
      ([todos, changes, discussions]) => { if (request === requestRef.current) setState({ snapshot: { todos, changes, discussions, since, through: until }, failed: false }) },
      () => { if (request === requestRef.current) setState((previous) => ({ ...previous, failed: true })) }
    )
  }, [since, through])
  useEffect(() => {
    if (!active) return
    load()
    return window.api.onDataChanged((scope) => { if (scope === 'todo' || scope === 'progress') load() })
  }, [active, load])
  return { ...state, retry: load }
}
