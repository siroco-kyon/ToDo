// 知らせの「元に戻す」で送る内容（React に依存しない）。
import type { Todo, UpdateTodoInput } from '../types'

/** 完了に戻すとき、前に完了した日時も戻す（今日の完了として数え直さない） */
export function restoredCompletion(before: Pick<Todo, 'status' | 'completed_at'>): Pick<UpdateTodoInput, 'restore_completed_at'> {
  return before.status === 'done' && before.completed_at ? { restore_completed_at: before.completed_at } : {}
}

const GUARDED = ['progress', 'status', 'start_date', 'due_date', 'memo', 'assignee_id'] as const

/** 保存した直後の値のままのときだけ戻す。あとからほかの人が変えた値は消さない */
export function guardedUndo(undo: UpdateTodoInput, saved: Todo): UpdateTodoInput {
  const expected = Object.fromEntries(GUARDED.filter((field) => undo[field] !== undefined).map((field) => [field, saved[field]]))
  return { ...undo, ...(Object.keys(expected).length > 0 && { expected_values: expected }) }
}

/** 変更を戻す。日程は保存したときの控えで戻し、後続とサブタスクまで変える前の日付にする（日付だけを送ると、後続の期間が延びたまま残ることがある） */
export async function undoTodoUpdate(saved: Pick<Todo, 'gantt_undo_id'>, undo: UpdateTodoInput, update: (data: UpdateTodoInput) => Promise<unknown>): Promise<void> {
  const { start_date, due_date, expected_values, ...rest } = undo
  if (!saved.gantt_undo_id || (start_date === undefined && due_date === undefined)) {
    await update(undo)
    return
  }
  await window.api.ganttChange({ kind: 'undo', id: saved.gantt_undo_id })
  if (Object.keys(rest).length === 0) return
  const { start_date: _start, due_date: _due, ...expected } = expected_values ?? {}
  await update({ ...rest, expected_values: expected })
}
