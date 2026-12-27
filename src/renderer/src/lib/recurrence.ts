// タスクの繰り返し（完了にすると次回分を作る）の表記と、次回分の日付の計算（画面用。React に依存しない）。
// 日付の計算は server/src/shared/todo-recurrence.ts と同じ。tests/recurrence-dates.cjs で一致を確かめている。
import { nextRecurrenceDateKey, nextRecurrenceDates } from '../../../../server/src/shared/todo-recurrence'
export { nextRecurrenceDateKey }
import type { Todo, TodoRecurrence } from '../types'
import { formatShortDate } from './dueDate'

export const TODO_RECURRENCE_OPTIONS: ReadonlyArray<{ value: TodoRecurrence; label: string }> = [
  { value: 'daily', label: '毎日' },
  { value: 'weekly', label: '毎週' },
  { value: 'monthly', label: '毎月' },
  { value: 'yearly', label: '毎年' }
]

/** 毎日・毎週・毎月・毎年。繰り返さない・知らない値は null */
export function recurrenceKindLabel(recurrence: string | null | undefined): string | null {
  return TODO_RECURRENCE_OPTIONS.find((option) => option.value === recurrence)?.label ?? null
}

/** 毎年の基準の月日（期限、なければ開始日）。例: 10/18 */
function yearlyMonthDay(todo: Pick<Todo, 'start_date' | 'due_date'>): string | null {
  const dateKey = (todo.due_date ?? todo.start_date)?.slice(0, 10)
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null
  return `${Number(dateKey.slice(5, 7))}/${Number(dateKey.slice(8, 10))}`
}

/** 繰り返しの表記。毎年は月日を付ける（例: 毎年 10/18。月日は期限、なければ開始日）。繰り返さないときは null */
export function todoRecurrenceLabel(todo: Pick<Todo, 'recurrence' | 'start_date' | 'due_date'>): string | null {
  const label = recurrenceKindLabel(todo.recurrence)
  if (!label) return null
  if (todo.recurrence !== 'yearly') return label
  const monthDay = yearlyMonthDay(todo)
  return monthDay ? `${label} ${monthDay}` : label
}

type RecurrenceSource = Pick<Todo, 'recurrence' | 'start_date' | 'due_date' | 'recurrence_skip_weekends' | 'recurrence_skip_holidays' | 'recurrence_basis' | 'recurrence_created_id'>

/**
 * 完了にしたときに作る次回分の期限（期限がなければ開始日）。日付がないときは null。
 * 土日をスキップする設定なら、土日に当たるときは月曜にずらす。祝日は画面では数えないので、
 * 祝日をスキップする設定のときは holidayMayShift を立てる（日付がさらに後ろへずれることがある）
 */
export function nextRecurrenceDue(todo: RecurrenceSource): { kind: '期限' | '開始日'; dateKey: string; holidayMayShift: boolean } | null {
  const recurrence = TODO_RECURRENCE_OPTIONS.find((option) => option.value === todo.recurrence)?.value
  if (!recurrence) return null
  const dates = nextRecurrenceDates(todo, recurrence, candidate => {
    if (todo.recurrence_skip_weekends) {
      while ([0, 6].includes(new Date(`${candidate}T00:00:00`).getDay())) candidate = nextRecurrenceDateKey(candidate, 'daily')
    }
    return candidate
  })
  const dateKey = dates.due_date ?? dates.start_date
  return dateKey ? { kind: dates.due_date ? '期限' : '開始日', dateKey, holidayMayShift: Boolean(todo.recurrence_skip_holidays) } : null
}

/** 繰り返しのタスクの完了を取り消したときの知らせ。繰り返さないときは null */
export function recurrenceReopenMessage(todo: Pick<Todo, 'recurrence'>): string | null {
  return recurrenceKindLabel(todo.recurrence)
    ? '作った次回分はそのまま残ります（もう一度完了にしても、次回分は増えません）'
    : null
}

/** 完了にしたあとの知らせ（例: 毎年 10/20 の次回分（期限 2027/10/20）を作りました）。繰り返さないときは null */
export function recurrenceDoneMessage(todo: RecurrenceSource, today = new Date()): string | null {
  if (!todo.recurrence_created_id) return null
  const label = todoRecurrenceLabel(todo)
  if (!label) return null
  const next = nextRecurrenceDue(todo)
  // 祝日でずれるかは画面では分からないので、そのときは日付を書かない
  return next && !next.holidayMayShift
    ? `${label}の次回分（${next.kind} ${formatShortDate(next.dateKey, today)}）を作りました`
    : `${label}の次回分を作りました`
}
