import { useCallback, useEffect, useRef, useState } from 'react'
import { toDateKey } from '../lib/dueDate'
import { countUnseenActivity, readProgressSeen, subscribeProgressSeenAt } from '../lib/progressActivity'
import { serverNow } from '../lib/serverClock'
import { loadTimeline, readShowTweets } from '../lib/timelineItems'

// 上部の進捗タブの新着件数。表示中はタブ内の新着チップで示す。
export function useProgressUnseenCount(userId: string | null, viewing: boolean, hiddenTodoIds: Set<string>): number {
  const [count, setCount] = useState(0)
  const requestRef = useRef(0)

  const load = useCallback(async (): Promise<void> => {
    const request = ++requestRef.current
    const seen = userId ? readProgressSeen(userId) : null
    if (!userId || viewing || !seen) {
      setCount(0)
      return
    }
    const from = toDateKey(new Date(seen.since))
    const to = toDateKey(new Date(serverNow()))
    try {
      const notes = await loadTimeline(from > to ? to : from, to, readShowTweets(userId))
      if (request === requestRef.current) setCount(countUnseenActivity(notes, userId, seen, hiddenTodoIds))
    } catch {
      // 件数が出せなくても、ほかの操作には影響させない
    }
  }, [hiddenTodoIds, userId, viewing])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => window.api.onDataChanged((scope) => {
    if (scope === 'progress') void load()
  }), [load])

  useEffect(() => subscribeProgressSeenAt(() => void load()), [load])

  return count
}
