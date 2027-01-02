import type Database from 'better-sqlite3'


/** 「元に戻す」で完了・保留に戻すときの、前に完了・保留にした日時。日時として読めない・未来の値は使わない */
export function restoredCompletedAt(value: unknown, now: string): string | undefined {
  if (typeof value !== 'string') return undefined
  const time = Date.parse(value)
  return Number.isFinite(time) && time <= Date.parse(now) ? new Date(time).toISOString() : undefined
}

export function stopNoteOf(data: { stop_note?: unknown }): string | undefined {
  return typeof data.stop_note === 'string' && data.stop_note.trim() ? data.stop_note.trim() : undefined
}

type ActiveStatus = 'not_started' | 'active' | 'on_hold' | 'done'
const ACTIVE_STATUSES: readonly string[] = ['not_started', 'active', 'on_hold', 'done'] satisfies ActiveStatus[]

/** アーカイブしたあとにほかの画面で戻して進めたタスクを、遅れて押した「元に戻す」で前の状態に戻さない */
export function assertStillArchived(todo: { status: string } | undefined): void {
  if (!todo) throw new Error('タスクが見つかりません。再読み込みしてください')
  if (todo.status !== 'archived') throw new Error('このタスクは、もうアーカイブから戻されています。今の状態のままにしました')
}

/** アーカイブから復元するときの状態。変更履歴の最後のアーカイブの直前に戻し、履歴がなければ残っている日時と進捗から決める */
export function statusBeforeArchive(db: Database.Database, todo: { id: string; completed_at: string | null; on_hold_since: string | null; progress: number }): ActiveStatus {
  const last = db.prepare("SELECT old_value FROM TodoChangeLogs WHERE todo_id = ? AND field = 'status' AND new_value = 'archived' ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(todo.id) as { old_value: string | null } | undefined
  if (last?.old_value && ACTIVE_STATUSES.includes(last.old_value)) return last.old_value as ActiveStatus
  if (todo.completed_at) return 'done'
  if (todo.on_hold_since) return 'on_hold'
  return todo.progress > 0 ? 'active' : 'not_started'
}
