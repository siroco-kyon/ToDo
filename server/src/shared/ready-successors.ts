import type Database from 'better-sqlite3'
import { toLocalDateKey } from './recurring-period'

export interface ReadySuccessor {
  id: string
  title: string
  status: string
  assignee_id: string | null
  /** 待機日数があって、まだ始められないときだけ。始められる日 */
  from: string | null
}

export const isFinished = (status: string): boolean => status === 'done' || status === 'archived'

/**
 * このタスクが終わって、先行が全部そろった後続（完了・保留中・アーカイブ済みは除く）。
 * アーカイブした先行は終わったものとして数える。待機日数は、予定の期限ではなく実際に終わった日から数える
 */
export function readySuccessors(db: Database.Database, id: string, now = new Date()): ReadySuccessor[] {
  const successors = db.prepare(
    `SELECT t.* FROM TodoDependencies d JOIN Todos t ON t.id = d.successor_todo_id
     WHERE d.predecessor_todo_id = ? AND t.status IN ('not_started', 'active')
     ORDER BY t.start_date IS NULL, t.start_date, t.title`
  ).all(id) as Array<{ id: string; title: string; status: string; assignee_id?: string | null }>
  const predecessors = db.prepare(
    `SELECT p.status, COALESCE(p.completed_at, p.archived_at) AS finished_at, d.lag_days
     FROM TodoDependencies d JOIN Todos p ON p.id = d.predecessor_todo_id WHERE d.successor_todo_id = ?`
  )
  const today = toLocalDateKey(now)
  return successors.flatMap((todo) => {
    const before = predecessors.all(todo.id) as Array<{ status: string; finished_at: string | null; lag_days: number }>
    if (!before.every((row) => isFinished(row.status))) return []
    const from = before.filter((row) => row.lag_days > 0).map((row) => {
      const date = row.finished_at ? new Date(row.finished_at) : new Date(now)
      date.setDate(date.getDate() + row.lag_days + 1)
      return toLocalDateKey(date)
    }).sort().pop() ?? null
    return [{ id: todo.id, title: todo.title, status: todo.status, assignee_id: todo.assignee_id ?? null, from: from && from > today ? from : null }]
  })
}

/** 自分で終えた人への一言に使う、次に始められるタスク */
export interface NextReady {
  title: string
  from: string | null
  count: number
}

export function nextReady(successors: ReadySuccessor[]): NextReady | undefined {
  return successors.length > 0 ? { title: successors[0].title, from: successors[0].from, count: successors.length } : undefined
}
