import { useCallback, useEffect, useState } from 'react'
import { shiftDateKey } from '../lib/dueDate'

/** さかのぼる日数（今日を含む） */
const DAYS = 14

/**
 * 自分が最近進捗ログを書いたタスクの ID（新しい順）と、開いてから投稿したタスクの ID（古い順）と、それを足す関数。
 * 続けて書いている間に候補が動いて押し間違えないよう、投稿した分は別に返す（次に開いたときは、新しい順に混ざる）
 */
export function useRecentNoteTasks(userId: string | null, today: string): [recent: string[], added: string[], add: (todoId: string) => void] {
  const [recent, setRecent] = useState<string[]>([])
  const [added, setAdded] = useState<string[]>([])
  useEffect(() => {
    let active = true
    setRecent([])
    setAdded([])
    window.api.progressNoteGetByRange(shiftDateKey(today, 1 - DAYS), today).then((notes) => {
      if (!active) return
      const mine = notes.filter((note) => userId === null || note.user_id === userId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at)).map((note) => note.todo_id)
      setRecent([...new Set(mine)])
    }, () => { /* 候補に出ないだけで、検索からは選べる */ })
    return () => { active = false }
  }, [userId, today])
  const add = useCallback((todoId: string) => setAdded((previous) => previous.includes(todoId) ? previous : [...previous, todoId]), [])
  return [recent, added, add]
}
