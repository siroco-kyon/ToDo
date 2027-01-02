import type Database from 'better-sqlite3'
import { restoredCompletedAt } from './completion'

// サブタスクの状態（未着手・進行中・保留中・完了）。サーバー版・デスクトップ版で共通。
// 進捗率・完了と食い違わないよう、状態そのものは保存しない。人が選んだ状態だけを work_state に残し、
// status は done・work_state・progress から SQLite が計算する。前からある行も、移し替えずに正しい状態になる。

export type SubTaskStatus = 'not_started' | 'active' | 'on_hold' | 'done'

const SUBTASK_STATUSES: readonly string[] = ['not_started', 'active', 'on_hold', 'done'] satisfies SubTaskStatus[]

const STATUS_SQL = `CASE
  WHEN done = 1 THEN 'done'
  WHEN work_state IN ('not_started', 'active', 'on_hold') THEN work_state
  WHEN progress > 0 THEN 'active'
  ELSE 'not_started' END`

export function installSubTaskStatus(db: Database.Database): void {
  // 計算で出す列は table_info には出ないので、table_xinfo で見る
  const columns = (db.prepare('PRAGMA table_xinfo(SubTasks)').all() as { name: string }[]).map((column) => column.name)
  if (!columns.includes('work_state')) db.exec('ALTER TABLE SubTasks ADD COLUMN work_state TEXT')
  if (!columns.includes('status')) db.exec(`ALTER TABLE SubTasks ADD COLUMN status TEXT GENERATED ALWAYS AS (${STATUS_SQL}) VIRTUAL`)
}

/** 取り込むときに残してよい値だけを返す */
export function workStateOf(value: unknown): string | null {
  return typeof value === 'string' && value !== 'done' && SUBTASK_STATUSES.includes(value) ? value : null
}

interface Current { id: string; todo_id: string; progress: number; done: number; completed_at: string | null; work_state?: string | null }
interface Patch { status?: SubTaskStatus; done?: boolean; progress?: number; restore_completed_at?: string }

const clamp = (value: number): number => Math.max(0, Math.min(100, Math.round(value)))

/** 完了にする直前の進捗率。記録がなければ undefined */
function progressBeforeDone(db: Database.Database, id: string): number | undefined {
  const last = db.prepare("SELECT old_value FROM SubTaskChangeLogs WHERE subtask_id = ? AND field = 'progress' AND new_value = '100' ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(id) as { old_value: string | null } | undefined
  return last && clamp(Number(last.old_value) || 0)
}

/** この変更で完了になるか（状態・チェック・進捗のどれで送られても同じ） */
export function completesSubTask(data: Patch): boolean {
  return data.status !== undefined ? data.status === 'done' : Boolean(data.done) || data.progress === 100
}

/** 状態・完了・進捗率の変更を、食い違わないようにまとめて保存する。状態を送られたら、状態を優先する */
export function saveSubTaskState(db: Database.Database, current: Current, data: Patch): void {
  const { status } = data
  if (status === undefined && data.done === undefined && data.progress === undefined) return
  if (status !== undefined && !SUBTASK_STATUSES.includes(status)) throw new Error('サブタスクの状態が不正です')
  const listMode = Boolean((db.prepare('SELECT list_mode FROM Todos WHERE id = ?').get(current.todo_id) as { list_mode: number } | undefined)?.list_mode)
  if (listMode && (status === 'active' || status === 'on_hold')) throw new Error('ToDoリストの項目は、済みかどうかだけを変えられます')
  const reopened = Boolean(current.done) && (status !== undefined ? status !== 'done' : data.done === false)
  const asked = data.progress !== undefined ? clamp(Number(data.progress) || 0)
    // 完了の前の進捗に戻す。覚えていなければ、チェックを外したときは 99%（これまでどおり）。ToDoリストの項目は途中の進捗を持たない
    : reopened ? (listMode ? 0 : progressBeforeDone(db, current.id) ?? (status ? 0 : 99)) : current.progress
  const done = status !== undefined ? status === 'done' : data.done ?? asked >= 100
  const progress = done ? 100 : Math.min(asked, 99)
  const now = new Date().toISOString()
  const completedAt = !done ? null : (current.done && current.completed_at) || (restoredCompletedAt(data.restore_completed_at, now) ?? now)
  // 完了と、完了を外したときは、選んだ状態を忘れる（進捗率から決まる）。未着手のまま進めたら進行中にする（タスクと同じ）
  const forget = done || Boolean(current.done) || (current.work_state === 'not_started' && progress > 0 && progress !== current.progress)
  // 0% の未着手は、選んでいないのと同じ
  const chosen = status === 'not_started' && progress === 0 ? null : status
  const workState = done ? null : chosen !== undefined ? chosen : (forget ? null : current.work_state ?? null)
  db.prepare('UPDATE SubTasks SET progress = ?, done = ?, completed_at = ?, work_state = ? WHERE id = ?')
    .run(progress, done ? 1 : 0, completedAt, workState, current.id)
}
