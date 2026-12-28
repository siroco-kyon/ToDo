import type Database from 'better-sqlite3'
import type { ScheduleChange, ScheduleImpact } from './schedule-impact'

// 日程の変更を元に戻すときに使う。連鎖の計算は逆向きにたどれない（子の期限で延びた期間や、付け足した期限が残る）ので、
// 計算し直さずに変える前の日付をそのまま書く。そのために、まわりの日程が変わっていないかを先に確かめる。

type Dates = { start_date: string | null; due_date: string | null }
type Neighbor = Dates & { id: string; frozen: number }
export type ScheduleContext = { edges: unknown[]; neighbors: Neighbor[]; latest: Record<string, string | null> }

const day = (value: string | null | undefined): string | null => value?.slice(0, 10) || null
const same = (a: Dates, b: Dates): boolean => day(a.start_date) === day(b.start_date) && day(a.due_date) === day(b.due_date)

/** 動かしたタスクにつながる依存関係と、その相手の日程、動かさなかったサブタスクのいちばん遅い期限 */
export function scheduleContext(db: Database.Database, impact: ScheduleImpact): ScheduleContext {
  const ids = new Set(impact.tasks.map((row) => row.id))
  const edges = (db.prepare('SELECT id, predecessor_todo_id, successor_todo_id, lag_days FROM TodoDependencies ORDER BY id').all() as
    Array<{ id: string; predecessor_todo_id: string; successor_todo_id: string; lag_days: number }>)
    .filter((edge) => ids.has(edge.predecessor_todo_id) || ids.has(edge.successor_todo_id))
  const around = [...new Set(edges.flatMap((edge) => [edge.predecessor_todo_id, edge.successor_todo_id]))].filter((id) => !ids.has(id)).sort()
  const task = db.prepare("SELECT id, start_date, due_date, (status IN ('done', 'archived')) AS frozen FROM Todos WHERE id = ?")
  const children = db.prepare('SELECT id, due_date FROM SubTasks WHERE todo_id = ? AND due_date IS NOT NULL')
  const moved = new Set(impact.children.map((row) => row.id))
  const latest: ScheduleContext['latest'] = {}
  for (const id of ids) {
    latest[id] = (children.all(id) as Array<{ id: string; due_date: string }>).filter((row) => !moved.has(row.id))
      .map((row) => row.due_date.slice(0, 10)).sort().pop() ?? null
  }
  return { edges, neighbors: around.map((id) => task.get(id) as Neighbor), latest }
}

/** 変えた直後のままで、変える前の日付をそのまま書いてよいか。名前や進捗だけの変更は妨げない */
export function canRestoreSchedule(db: Database.Database, impact: ScheduleImpact, context: ScheduleContext): boolean {
  const current = (table: 'Todos' | 'SubTasks', rows: ScheduleChange[]): boolean => {
    const find = db.prepare(`SELECT start_date, due_date FROM ${table} WHERE id = ?`)
    return rows.every((row) => {
      const found = find.get(row.id) as Dates | undefined
      return found !== undefined && same(found, row.after)
    })
  }
  if (!current('Todos', impact.tasks) || !current('SubTasks', impact.children)) return false
  const now = scheduleContext(db, impact)
  if (JSON.stringify([now.edges, now.neighbors]) !== JSON.stringify([context.edges, context.neighbors])) return false
  // あとから足したサブタスクの期限が、戻したあとの親の期限より後にならないか
  const list = db.prepare('SELECT list_mode FROM Todos WHERE id = ?')
  return impact.tasks.every(({ id, before }) => {
    const latest = now.latest[id]
    if (!latest || latest <= (context.latest[id] ?? '')) return true
    return Boolean((list.get(id) as { list_mode: number }).list_mode) || Boolean(before.due_date && latest <= before.due_date)
  })
}

/** 日程の欄を直したときの変化。起点は、欄の値を書く前から連鎖で補正したあとまでを1つにまとめる */
export function editedSchedule(before: Dates & { id: string }, after: Dates, cascade: ScheduleImpact): ScheduleImpact {
  const dates = (value: Dates): Dates => ({ start_date: day(value.start_date), due_date: day(value.due_date) })
  const root = same(before, after) ? [] : [{ id: before.id, before: dates(before), after: dates(after) }]
  return { tasks: [...root, ...cascade.tasks.filter((row) => row.id !== before.id)], children: cascade.children }
}

export function reverseSchedule(impact: ScheduleImpact): ScheduleImpact {
  const reverse = (rows: ScheduleChange[]): ScheduleChange[] => rows.map(({ id, before, after }) => ({ id, before: after, after: before }))
  return { tasks: reverse(impact.tasks), children: reverse(impact.children) }
}
