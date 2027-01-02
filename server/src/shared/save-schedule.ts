import type Database from 'better-sqlite3'
import crypto from 'node:crypto'
import { normalizeDateKey } from './date-key'
import { isFinished } from './ready-successors'
import { scheduleImpact, scheduleSignature, type ScheduleImpact, type DatedChild, type ScheduleEdit } from './schedule-impact'

type Task = { id: string; status: string; list_mode: number; start_date: string | null; due_date: string | null }

// 呼び出し側の更新トランザクション内で再計算し、親・後続・子の履歴を1つの操作にまとめる。
// saved は、起点の欄をもう書いてあるときの、書く前の日程（asked_due は、欄に入れた期限）。
export function saveSchedule<T extends Task>(
  db: Database.Database, root: string, lookup: (id: string) => T, maxDue: (id: string) => string | null,
  update: (before: T, dates: Pick<Task, 'start_date' | 'due_date'>) => void,
  operationId: string, now: string, userId: string | null | undefined,
  edit?: ScheduleEdit & { expected: string }, saved?: Pick<Task, 'start_date' | 'due_date'> & { asked_due?: string | null }
): ScheduleImpact {
  const edges = db.prepare('SELECT predecessor_todo_id, successor_todo_id, lag_days FROM TodoDependencies ORDER BY created_at ASC')
    .all() as Array<{ predecessor_todo_id: string; successor_todo_id: string; lag_days: number }>
  const written = saved && datesChanged(saved, lookup(root)) ? saved : undefined
  const impact = scheduleImpact(root, edges, lookup, maxDue, id => db.prepare(
    'SELECT id, todo_id, start_date, due_date FROM SubTasks WHERE todo_id = ? AND (start_date IS NOT NULL OR due_date IS NOT NULL)'
  ).all(id) as DatedChild[], edit, undefined, written)
  // 状態だけを変えた保存（完了の取り消しなど）では、そのタスクが動かないかぎり後続も動かさない
  if (saved && !written && !impact.tasks.some((row) => row.id === root)) return { tasks: [], children: [] }
  if (edit && edit.expected !== scheduleSignature(impact)) {
    throw new Error('予告から日程が変わったため保存していません。最新の予定を確認してもう一度操作してください。')
  }
  for (const change of impact.tasks) update(lookup(change.id), change.after)
  moveChildren(db,impact,operationId,now,userId)
  return impact
}

/** 日程か、連鎖の条件（ToDoリストかどうか・完了やアーカイブからの再開）が変わったときだけ、連鎖を計算する。メモや進捗だけの保存では日程を動かさない */
export function needsCascade(before: Omit<Task, 'id'>, after: Omit<Task, 'id'>): boolean {
  return datesChanged(before, after) || Boolean(before.list_mode) !== Boolean(after.list_mode)
    || (isFinished(before.status) && !isFinished(after.status))
}

function datesChanged(before: Pick<Task, 'start_date' | 'due_date'>, after: Pick<Task, 'start_date' | 'due_date'>): boolean {
  return normalizeDateKey(before.start_date) !== normalizeDateKey(after.start_date) || normalizeDateKey(before.due_date) !== normalizeDateKey(after.due_date)
}

/** 期限のない親に、サブタスクの期限から入れる期限。子の期限が親の開始より前でも、開始より前にはしない */
export function dueFromChildren(latestChildDue: string, start: string | null | undefined): string {
  const startKey = normalizeDateKey(start)
  return startKey && startKey > latestChildDue ? startKey : latestChildDue
}

export function moveChildren(db:Database.Database, impact:ScheduleImpact, operationId:string,now:string,userId?:string|null):void {
  if (!impact.children.length) return
  const move = db.prepare('UPDATE SubTasks SET start_date = ?, due_date = ? WHERE id = ?')
  const log = db.prepare(userId === undefined
    ? "INSERT INTO SubTaskChangeLogs (id,subtask_id,todo_id,field,old_value,new_value,created_at,operation_id) SELECT ?,id,todo_id,'due_date',?,?,?,? FROM SubTasks WHERE id = ?"
    : "INSERT INTO SubTaskChangeLogs (id,subtask_id,todo_id,field,old_value,new_value,created_at,operation_id,user_id) SELECT ?,id,todo_id,'due_date',?,?,?,?,? FROM SubTasks WHERE id = ?")
  for (const { id, before, after } of impact.children) {
    move.run(after.start_date, after.due_date, id)
    if (before.due_date !== after.due_date) {
      log.run(crypto.randomUUID(), before.due_date, after.due_date, now, operationId, ...(userId === undefined ? [] : [userId]), id)
    }
  }
}
