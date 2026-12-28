import type Database from 'better-sqlite3'
import crypto from 'node:crypto'
import { scheduleImpact, scheduleSignature, type ScheduleImpact, type DatedChild, type ScheduleEdit } from './schedule-impact'

type Task = { id: string; status: string; list_mode: number; start_date: string | null; due_date: string | null }

// 呼び出し側の更新トランザクション内で再計算し、親・後続・子の履歴を1つの操作にまとめる。
export function saveSchedule<T extends Task>(
  db: Database.Database, root: string, lookup: (id: string) => T, maxDue: (id: string) => string | null,
  update: (before: T, dates: Pick<Task, 'start_date' | 'due_date'>) => void,
  operationId: string, now: string, userId: string | null | undefined,
  edit?: ScheduleEdit & { expected: string }
): ScheduleImpact {
  const edges = db.prepare('SELECT predecessor_todo_id, successor_todo_id, lag_days FROM TodoDependencies ORDER BY created_at ASC')
    .all() as Array<{ predecessor_todo_id: string; successor_todo_id: string; lag_days: number }>
  const impact = scheduleImpact(root, edges, lookup, maxDue, id => db.prepare(
    'SELECT id, todo_id, start_date, due_date FROM SubTasks WHERE todo_id = ? AND (start_date IS NOT NULL OR due_date IS NOT NULL)'
  ).all(id) as DatedChild[], edit)
  if (edit && edit.expected !== scheduleSignature(impact)) {
    throw new Error('予告から日程が変わったため保存していません。最新の予定を確認してもう一度操作してください。')
  }
  for (const change of impact.tasks) update(lookup(change.id), change.after)
  moveChildren(db,impact,operationId,now,userId)
  return impact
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
