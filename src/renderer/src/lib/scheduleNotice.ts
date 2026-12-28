// 詳細の日程の変更を保存したあとの知らせ（React に依存しない）。
// 期限はサブタスクの期限より前にならず、開始日は先行のタスクに合わせて動くので、送った値ではなく保存された値で書く
import type { Todo, UpdateTodoInput } from '../types'
import { formatShortDate } from './dueDate'
import { todoRecurrenceLabel } from './recurrence'

export type Schedule = Pick<Todo, 'start_date' | 'due_date' | 'recurrence' | 'recurrence_rule'>

export function scheduleOf(todo: Schedule): Schedule {
  return {
    start_date: todo.start_date?.slice(0, 10) || null,
    due_date: todo.due_date?.slice(0, 10) || null,
    recurrence: todo.recurrence ?? null,
    recurrence_rule: todo.recurrence_rule ?? null
  }
}

/** sent は送った変更、base は変える前の日程。何も変わらなかったときは undo を付けない */
export function savedScheduleNotice(
  sent: UpdateTodoInput, base: Schedule, saved: Todo, latestSubTaskDue: string | null
): { message: string; undo?: UpdateTodoInput } {
  const after = scheduleOf(saved)
  const undo: UpdateTodoInput = {}
  const expected: Record<string, unknown> = {}
  // 自分が送った欄だけを戻す。ほかの欄は、開いているあいだにほかの人が変えたものかもしれない
  for (const field of ['start_date', 'due_date', 'recurrence', 'recurrence_rule'] as const) {
    if (sent[field] === undefined || after[field] === base[field]) continue
    Object.assign(undo, { [field]: base[field] })
    expected[field] = after[field]
  }
  const undoable = saved.gantt_undo_id || Object.keys(expected).length > 0
  const datesSent = sent.start_date !== undefined || sent.due_date !== undefined
  const repeatSent = sent.recurrence !== undefined || sent.recurrence_rule !== undefined
  const dueAdjusted = sent.due_date !== undefined && after.due_date !== (sent.due_date || null)
  const startAdjusted = sent.start_date !== undefined && after.start_date !== (sent.start_date || null)
  const reason = dueAdjusted && after.due_date === latestSubTaskDue
    ? '（サブタスクの期限に合わせました）'
    : dueAdjusted || startAdjusted ? '（依存関係に合わせました）' : ''
  let message = `日程を変更しました${reason}`
  if (!datesSent) {
    message = `繰り返しを「${todoRecurrenceLabel({ ...after, start_date: null, due_date: null }) ?? 'なし'}」にしました`
  } else if (sent.due_date !== undefined && after.due_date && after.due_date !== base.due_date) {
    message = `期限を${formatShortDate(after.due_date)}にしました${reason}`
  } else if (!undoable && !repeatSent) {
    message = `${sent.due_date !== undefined && after.due_date ? `期限は${formatShortDate(after.due_date)}のままです` : '日程は変わりませんでした'}${reason}`
  }
  return { message, ...(undoable && { undo: Object.keys(expected).length ? { ...undo, expected_values: expected } : {} }) }
}

/** ほかの人の変更とぶつかって保存できなかったときに添える、いまの値（例: 期限 1/3）。ぶつかっていなければ空 */
export function changedScheduleText(sent: UpdateTodoInput, base: Schedule, latest: Schedule): string {
  const now = scheduleOf(latest)
  const date = (value: string | null): string => value ? formatShortDate(value) : 'なし'
  const parts: string[] = []
  if (sent.start_date !== undefined && now.start_date !== base.start_date) parts.push(`開始 ${date(now.start_date)}`)
  if (sent.due_date !== undefined && now.due_date !== base.due_date) parts.push(`期限 ${date(now.due_date)}`)
  if ((sent.recurrence !== undefined || sent.recurrence_rule !== undefined)
    && (now.recurrence !== base.recurrence || now.recurrence_rule !== base.recurrence_rule)) {
    parts.push(`繰り返し ${todoRecurrenceLabel({ ...now, start_date: null, due_date: null }) ?? 'なし'}`)
  }
  return parts.join('・')
}
