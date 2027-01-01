import { useCallback, useEffect, useState } from 'react'
import { shiftDateKey } from '../lib/dueDate'

/** さかのぼる日数（今日を含む） */
const DAYS = 14

/**
 * 自分が最近進捗ログを書いたタスクの ID（新しい順）と、投稿したタスクを足す関数。
 * 続けて書いている間に候補が動いて押し間違えないよう、すでにあるタスクの順は変えない
 */
export function useRecentNoteTasks(userId: string | null, today: string): [string[], (todoId: string) => void] {
  const [ids, setIds] = useState<string[]>([])
  useEffect(() => {
    let active = true
    setIds([])
    window.api.progressNoteGetByRange(shiftDateKey(today, 1 - DAYS), today).then((notes) => {
      if (!active) return
      const mine = notes.filter((note) => userId === null || note.user_id === userId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at)).map((note) => note.todo_id)
      // 読み込みを待つ間に投稿した分は先頭に残す
      setIds((added) => [...new Set([...added, ...mine])])
    }, () => { /* 候補に出ないだけで、検索からは選べる */ })
    return () => { active = false }
  }, [userId, today])
  const add = useCallback((todoId: string) => setIds((previous) => previous.includes(todoId) ? previous : [todoId, ...previous]), [])
  return [ids, add]
}
