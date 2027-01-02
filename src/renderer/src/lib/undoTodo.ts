// 知らせの「元に戻す」で送る内容（React に依存しない）。
import type { SubTask, Todo, UpdateSubTaskInput, UpdateTodoInput } from '../types'

/** 完了に戻すとき、前に完了した日時も戻す（今日の完了として数え直さない） */
export function restoredCompletion(before: Pick<Todo, 'status' | 'completed_at'>): Pick<UpdateTodoInput, 'restore_completed_at'> {
  return before.status === 'done' && before.completed_at ? { restore_completed_at: before.completed_at } : {}
}

/** 状態を戻すときに送る内容。完了・保留にした日時も前のものに戻す */
export function restoredStatus(before: Pick<Todo, 'status' | 'completed_at' | 'on_hold_since'>): Pick<UpdateTodoInput, 'status' | 'restore_completed_at' | 'restore_on_hold_since'> {
  return {
    status: before.status,
    ...restoredCompletion(before),
    ...(before.status === 'on_hold' && before.on_hold_since ? { restore_on_hold_since: before.on_hold_since } : {})
  }
}

/** 進捗率だけを変えるときに送る内容。完了（100% と出す）のタスクを下げたら、サブタスクと同じく完了を外す。
 *  サーバー側では外さない。ほかの人が完了にしたことをまだ知らない画面から、完了を取り消してしまうため */
export function progressPatch(todo: Pick<Todo, 'status'>, progress: number): Pick<UpdateTodoInput, 'progress' | 'status'> {
  return { progress, ...(todo.status === 'done' && progress < 100 && { status: progress > 0 ? 'active' : 'not_started' }) }
}

/** 状態の変更で日程が動いたときに、知らせに添える文（動いていなければ空） */
export function scheduleMovedNote(saved: Pick<Todo, 'schedule_moved_count'>): string {
  return saved.schedule_moved_count ? `（依存関係に合わせて${saved.schedule_moved_count}件の日程が動きました）` : ''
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
  if (!saved.gantt_undo_id) {
    await update(undo)
    return
  }
  if (Object.keys(rest).length === 0) {
    await window.api.ganttChange({ kind: 'undo', id: saved.gantt_undo_id })
    return
  }
  // 日程と状態は1回の保存で戻す（別々に送ると、状態を断られたときに日程だけ戻ってしまう）
  const { start_date: _start, due_date: _due, ...expected } = expected_values ?? {}
  await update({ ...rest, expected_values: expected, undo_schedule: saved.gantt_undo_id })
}

/** サブタスクの完了・進捗・日付の変更を戻すときに送る内容。完了と進捗は一緒に動くので、状態と進捗を両方戻す */
export function subTaskUndo(before: SubTask, data: UpdateSubTaskInput, saved: SubTask): UpdateSubTaskInput {
  const undo: UpdateSubTaskInput = {}
  const expected: Record<string, unknown> = {}
  if (data.done !== undefined || data.progress !== undefined) {
    Object.assign(undo, { status: before.status, progress: before.progress }, before.completed_at && { restore_completed_at: before.completed_at })
    Object.assign(expected, { status: saved.status, progress: saved.progress })
  }
  for (const field of ['start_date', 'due_date'] as const) {
    if (data[field] === undefined) continue
    undo[field] = before[field]
    expected[field] = saved[field]
  }
  return { ...undo, expected_values: expected }
}
