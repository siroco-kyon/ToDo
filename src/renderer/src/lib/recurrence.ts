// タスクの繰り返し（完了にすると次回分を作る）の表記と、次回分の日付の計算（画面用。React に依存しない）。
// 日付の計算は server/src/shared/todo-recurrence.ts と同じ。tests/recurrence-dates.cjs で一致を確かめている。
import { nextRecurrenceDateKey, nextRecurrenceDates, nextRuleDates } from '../../../../server/src/shared/todo-recurrence'
import { activeRecurrenceRule, RULE_WEEKDAYS, firstRuleDateKey, recurrenceRuleLabel, type OffDays, type RecurrenceRule, type RuleWeek } from '../../../../server/src/shared/recurrence-rule'
export { nextRecurrenceDateKey }
import type { Todo, TodoRecurrence } from '../types'
import { formatShortDate, parseDateOnly, toDateKey } from './dueDate'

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

/** 繰り返しの表記（例: 毎月 第2水曜、2週ごと 水曜）。毎年は月日を付ける（例: 毎年 10/18。月日は期限、なければ開始日）。繰り返さないときは null */
export function todoRecurrenceLabel(todo: Pick<Todo, 'recurrence' | 'recurrence_rule' | 'start_date' | 'due_date'>): string | null {
  const rule = activeRecurrenceRule(todo)
  if (rule) return recurrenceRuleLabel(rule)
  const label = recurrenceKindLabel(todo.recurrence)
  if (!label) return null
  if (todo.recurrence !== 'yearly') return label
  const monthDay = yearlyMonthDay(todo)
  return monthDay ? `${label} ${monthDay}` : label
}

type RecurrenceSource = Pick<Todo, 'recurrence' | 'recurrence_rule' | 'start_date' | 'due_date' | 'recurrence_skip_weekends' | 'recurrence_skip_holidays' | 'recurrence_basis' | 'recurrence_created_id'>

/** 次回分の日付。offDays（祝日）がなければ、祝日は数えない */
function nextDates(todo: RecurrenceSource, offDays: OffDays | null): ReturnType<typeof nextRecurrenceDates> | null {
  const recurrence = TODO_RECURRENCE_OPTIONS.find((option) => option.value === todo.recurrence)?.value
  if (!recurrence) return null
  const adjust = (candidate: string): string => {
    while ((todo.recurrence_skip_weekends && [0, 6].includes(parseDateOnly(candidate).getDay()))
      || (todo.recurrence_skip_holidays && offDays?.has(candidate))) candidate = nextRecurrenceDateKey(candidate, 'daily')
    return candidate
  }
  const rule = activeRecurrenceRule(todo)
  return rule
    ? nextRuleDates(todo, todo, recurrence, rule, offDays ?? new Set<string>(), adjust)
    : nextRecurrenceDates(todo, recurrence, adjust)
}

/** 次回の日付を出すのに祝日が要るか（祝日をスキップする設定か、最終営業日） */
export function needsHolidays(todo: Pick<Todo, 'recurrence' | 'recurrence_rule' | 'recurrence_skip_holidays'>): boolean {
  return Boolean(todo.recurrence && (todo.recurrence_skip_holidays || activeRecurrenceRule(todo)?.kind === 'last-workday'))
}

/**
 * 完了にしたときに作る次回分の期限（期限がなければ開始日）。日付がないときは null。
 * 土日・祝日をスキップする設定なら、当たるときは後ろへずらす。祝日を渡していなければ
 * holidayMayShift を立てる（日付が変わることがある）
 */
export function nextRecurrenceDue(todo: RecurrenceSource, offDays: OffDays | null = null): { kind: '期限' | '開始日'; dateKey: string; holidayMayShift: boolean } | null {
  const dates = nextDates(todo, offDays)
  const dateKey = dates?.due_date ?? dates?.start_date
  return dateKey ? { kind: dates?.due_date ? '期限' : '開始日', dateKey, holidayMayShift: !offDays && needsHolidays(todo) } : null
}

/** この先に作る次回分の期限（期限がなければ開始日）を count 回分。日付がなければ空 */
export function upcomingRecurrenceDates(todo: RecurrenceSource, offDays: OffDays | null, count = 3): string[] {
  const keys: string[] = []
  let current = todo
  for (let index = 0; index < count; index += 1) {
    const dates = nextDates(current, offDays)
    const key = dates?.due_date ?? dates?.start_date
    if (!dates || !key) break
    keys.push(key)
    current = { ...current, ...dates }
  }
  return keys
}

/** この回から作られて、まだ終わっていない次の回（完了を取り消したときなど、もうあるとき）。探す順は、作る側の openRecurringCopy と同じ */
export function openNextCopy(id: string, todos: readonly Todo[]): Todo | null {
  const seen = new Set([id])
  for (const from of seen) {
    for (const copy of todos.filter((todo) => todo.recurrence_source_id === from)) {
      if (copy.status !== 'done' && copy.status !== 'archived') return copy
      seen.add(copy.id)
    }
  }
  return null
}

/** 「1/8の回」の日付。期限、なければ開始日 */
export function occurrenceDate(todo: Pick<Todo, 'start_date' | 'due_date'>): string | null {
  return todo.due_date ?? todo.start_date
}

/** 1/13（水）。前の日付と年が変わるところだけ年を付ける */
export function formatRecurrenceDates(keys: string[], today = new Date()): string {
  return keys.map((key, index) => {
    const before = index ? parseDateOnly(keys[index - 1]) : today
    return `${formatShortDate(key, before)}（${RULE_WEEKDAYS[parseDateOnly(key).getDay()]}）`
  }).join('、')
}

/** 選んだときの最初の決まり。曜日と第何週は、今の期限（なければ開始日・今日）に合わせる */
export function defaultRecurrenceRule(kind: RecurrenceRule['kind'], dateKey: string): RecurrenceRule {
  const date = parseDateOnly(dateKey)
  const weekday = date.getDay()
  if (kind === 'weeks') return { kind, every: 2, weekday }
  if (kind === 'last-workday') return { kind }
  const week = Math.ceil(date.getDate() / 7)
  return { kind, week: week > 4 ? 'last' : week as RuleWeek, weekday }
}

/** 今の期限（なければ開始日）が決まりに当たらないとき、期限に勧める日。当たっていれば null */
export function suggestedRuleDue(rule: RecurrenceRule, dates: Pick<Todo, 'start_date' | 'due_date'>, offDays: OffDays, today = toDateKey(new Date())): string | null {
  const current = (dates.due_date ?? dates.start_date)?.slice(0, 10)
  if (current && firstRuleDateKey(current, rule, offDays) === current) return null
  return firstRuleDateKey(current && current > today ? current : today, rule, offDays)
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
