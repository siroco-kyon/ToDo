import type { SubTask, Todo } from '../types'
import { toDateKey } from './dueDate'

// 「ToDoリスト」（中の項目をチェックして使うタスク。期限はなしでもよい）の項目まわりの共通処理。
// 項目＝サブタスク。繰り返しの項目は周期が変わると未チェックに戻る（戻すのはサーバー／デスクトップ版の本体）。

export type ItemRecurrence = 'daily' | 'weekly' | 'monthly' | 'yearly'

/** 項目の繰り返しの選択肢。平日だけの毎日は recurrence='daily' + recurrence_workdays=1 */
export type ItemRepeatChoice = '' | 'daily' | 'workdays' | 'weekly' | 'monthly' | 'yearly'

type RepeatFields = Pick<SubTask, 'recurrence' | 'recurrence_workdays' | 'recurrence_day'>

export const ITEM_REPEAT_OPTIONS: Array<{ value: ItemRepeatChoice; label: string; title: string }> = [
  { value: '', label: '繰り返さない', title: 'チェックしたら「済み」に移ります' },
  { value: 'daily', label: '毎日', title: '毎日、未チェックに戻ります' },
  { value: 'workdays', label: '平日', title: '平日ごとに未チェックに戻ります（土日・祝日は前の平日の分が続きます）' },
  { value: 'weekly', label: '毎週', title: '毎週、選んだ曜日に未チェックに戻ります' },
  { value: 'monthly', label: '毎月', title: '毎月、選んだ日に未チェックに戻ります' },
  { value: 'yearly', label: '毎年', title: '毎年、選んだ月日に未チェックに戻ります' }
]

/** 毎週の曜日（Date#getDay の値）。月曜始まりで並べる */
export const WEEKDAY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 1, label: '月' }, { value: 2, label: '火' }, { value: 3, label: '水' }, { value: 4, label: '木' },
  { value: 5, label: '金' }, { value: 6, label: '土' }, { value: 0, label: '日' }
]

/** 毎月の日付。31 は「末日」（30日までの月はその月の最後の日） */
export const MONTH_DAY_OPTIONS: Array<{ value: number; label: string }> = [
  ...Array.from({ length: 30 }, (_, index) => ({ value: index + 1, label: `${index + 1}日` })),
  { value: 31, label: '末日' }
]

/** 毎年の月（1〜12月） */
export const MONTH_OPTIONS: Array<{ value: number; label: string }> = Array.from({ length: 12 }, (_, index) => ({ value: index + 1, label: `${index + 1}月` }))

const DEFAULT_WEEKLY_DAY = 1
const DEFAULT_MONTHLY_DAY = 1
/** 毎年の月日は「月×100＋日」の1つの数で持つ（10月18日 → 1018。サーバーの recurring-period.ts と同じ） */
const DEFAULT_YEARLY_DAY = 101

export function yearlyDayValue(month: number, day: number): number {
  return month * 100 + day
}

export function splitYearlyDay(value: number): { month: number; day: number } {
  return { month: Math.floor(value / 100), day: value % 100 }
}

function isYearlyDay(value: number): boolean {
  const { month, day } = splitYearlyDay(value)
  return Number.isInteger(value) && month >= 1 && month <= 12 && day >= 1 && day <= 31
}

/** 毎年を選んだときの初めの月日（今日） */
export function yearlyDayOfDate(date: Date = new Date()): number {
  return yearlyDayValue(date.getMonth() + 1, date.getDate())
}

export function isListTodo(todo: Pick<Todo, 'list_mode'> | null | undefined): boolean {
  return Boolean(todo?.list_mode)
}

export function repeatChoiceOf(subTask: Pick<SubTask, 'recurrence' | 'recurrence_workdays'>): ItemRepeatChoice {
  if (!subTask.recurrence) return ''
  if (subTask.recurrence === 'daily' && subTask.recurrence_workdays) return 'workdays'
  return subTask.recurrence
}

/** 繰り返しの選択に合わせた戻る曜日・日付・月日。未設定なら既定（月曜・1日・1月1日） */
export function repeatDayOf(choice: ItemRepeatChoice, day: number | null | undefined): number | null {
  if (choice === 'weekly') return day != null && day >= 0 && day <= 6 ? day : DEFAULT_WEEKLY_DAY
  if (choice === 'monthly') return day != null && day >= 1 && day <= 31 ? day : DEFAULT_MONTHLY_DAY
  if (choice === 'yearly') return day != null && isYearlyDay(day) ? day : DEFAULT_YEARLY_DAY
  return null
}

function yearlyText(value: number): string {
  const { month, day } = splitYearlyDay(value)
  return `${month}/${day}`
}

export function repeatFields(choice: ItemRepeatChoice, day: number | null = null): { recurrence: ItemRecurrence | null; recurrence_workdays: number; recurrence_day: number | null } {
  if (choice === '') return { recurrence: null, recurrence_workdays: 0, recurrence_day: null }
  if (choice === 'workdays') return { recurrence: 'daily', recurrence_workdays: 1, recurrence_day: null }
  if (choice === 'daily') return { recurrence: 'daily', recurrence_workdays: 0, recurrence_day: null }
  return { recurrence: choice, recurrence_workdays: 0, recurrence_day: repeatDayOf(choice, day) }
}

function weekdayLabel(day: number): string {
  return WEEKDAY_OPTIONS.find((option) => option.value === day)?.label ?? '月'
}

/** 短い表記（例: 毎日・平日・毎週水・毎月25日・毎月末・毎年10/18）。繰り返さない項目は null */
export function repeatLabel(subTask: RepeatFields): string | null {
  const choice = repeatChoiceOf(subTask)
  if (choice === '') return null
  if (choice === 'daily') return '毎日'
  if (choice === 'workdays') return '平日'
  const day = repeatDayOf(choice, subTask.recurrence_day)!
  if (choice === 'weekly') return `毎週${weekdayLabel(day)}`
  if (choice === 'yearly') return `毎年${yearlyText(day)}`
  return day === 31 ? '毎月末' : `毎月${day}日`
}

/** いつ未チェックに戻るかの説明（ツールチップ用） */
export function repeatTitle(subTask: RepeatFields): string {
  const choice = repeatChoiceOf(subTask)
  if (choice === '') return 'チェックしたら「済み」に移ります'
  if (choice === 'daily') return '毎日、未チェックに戻ります'
  if (choice === 'workdays') return '平日ごとに未チェックに戻ります（土日・祝日は前の平日の分が続きます）'
  const day = repeatDayOf(choice, subTask.recurrence_day)!
  if (choice === 'weekly') return `毎週${weekdayLabel(day)}曜に未チェックに戻ります`
  if (choice === 'yearly') return `毎年${yearlyText(day)}に未チェックに戻ります（その日がない年は月末）`
  return day === 31 ? '毎月の末日に未チェックに戻ります' : `毎月${day}日に未チェックに戻ります（その日がない月は末日）`
}

/** 繰り返さない項目で、期限が今日か過ぎているもの */
export function isDueByToday(item: Pick<SubTask, 'recurrence' | 'done' | 'due_date'>, todayKey: string = toDateKey(new Date())): boolean {
  return !item.recurrence && !item.done && item.due_date != null && item.due_date.slice(0, 10) <= todayKey
}

type ScheduleFields = Pick<SubTask, 'recurrence' | 'start_date' | 'due_date'>

/** 繰り返さない項目で、開始日が来たか、期限が今日か過ぎているもの（済んだかどうかは見ない） */
function isScheduledByToday(item: ScheduleFields, todayKey: string): boolean {
  if (item.recurrence) return false
  return (item.start_date != null && item.start_date.slice(0, 10) <= todayKey)
    || (item.due_date != null && item.due_date.slice(0, 10) <= todayKey)
}

/** 繰り返さない項目で、まだ済んでいない今日やるもの（開始日が来たか、期限が今日か過ぎている） */
export function isTodayItem(item: ScheduleFields & Pick<SubTask, 'done'>, todayKey: string = toDateKey(new Date())): boolean {
  return !item.done && isScheduledByToday(item, todayKey)
}

/** 繰り返さない項目の日付の表記（例: 10/20〜10/24・10/20から・10/24まで）。日付がなければ null */
export function itemPeriodText(item: ScheduleFields): string | null {
  if (item.recurrence) return null
  const short = (dateKey: string): string => {
    const [, m, d] = dateKey.slice(0, 10).split('-')
    return `${Number(m)}/${Number(d)}`
  }
  if (item.start_date && item.due_date) return `${short(item.start_date)}〜${short(item.due_date)}`
  if (item.start_date) return `${short(item.start_date)}から`
  if (item.due_date) return `${short(item.due_date)}まで`
  return null
}

/** 期限のよく使う選択肢（今日・明日・今週中／来週中の金曜） */
export function duePresets(today: Date = new Date()): Array<{ label: string; value: string }> {
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const shift = (days: number): string => {
    const date = new Date(base)
    date.setDate(date.getDate() + days)
    return toDateKey(date)
  }
  const weekday = base.getDay()
  // 月〜木は今週の金曜、金〜日は来週の金曜
  const untilFriday = weekday >= 1 && weekday <= 4 ? 5 - weekday : (5 - weekday + 7) % 7 || 7
  return [
    { label: '今日', value: shift(0) },
    { label: '明日', value: shift(1) },
    { label: weekday >= 1 && weekday <= 4 ? '今週中' : '来週中', value: shift(untilFriday) }
  ]
}

export interface ChecklistSummary {
  /** 項目の数（済んだものも含む） */
  total: number
  /** 繰り返しの項目の数と、今回の周期でチェック済みの数 */
  repeatTotal: number
  repeatDone: number
  /** 繰り返さない項目のうち、まだ済んでいないもの */
  openCount: number
  /** そのうち今日やるもの（開始日が来たか、期限が今日か過ぎている） */
  todayCount: number
}

export function summarizeChecklist(items: SubTask[], todayKey: string = toDateKey(new Date())): ChecklistSummary {
  let repeatTotal = 0
  let repeatDone = 0
  let openCount = 0
  let todayCount = 0
  for (const item of items) {
    if (item.recurrence) {
      repeatTotal++
      if (item.done) repeatDone++
    } else if (!item.done) {
      openCount++
      if (isTodayItem(item, todayKey)) todayCount++
    }
  }
  return { total: items.length, repeatTotal, repeatDone, openCount, todayCount }
}

/** 今日やる分が残っているか（繰り返しの項目の未チェック、または開始日が来たか期限が今日までのやること） */
export function hasRemainingToday(summary: ChecklistSummary): boolean {
  return summary.repeatDone < summary.repeatTotal || summary.todayCount > 0
}

/** 一覧・カンバン・ガント用の短い表記（例: 「今回 3/5・残り2」） */
export function checklistBadgeText(summary: ChecklistSummary): string {
  const parts: string[] = []
  if (summary.repeatTotal > 0) parts.push(`今回 ${summary.repeatDone}/${summary.repeatTotal}`)
  if (summary.openCount > 0) parts.push(`残り${summary.openCount}`)
  return parts.join('・') || (summary.total > 0 ? 'すべて済み' : '項目なし')
}

/** ガントの行に出す、もっと短い表記（例: 「3/5」「残り2」「3/5・残り2」「済み」）。項目がなければ空 */
export function checklistCountText(summary: ChecklistSummary): string {
  return [
    summary.repeatTotal > 0 ? `${summary.repeatDone}/${summary.repeatTotal}` : '',
    summary.openCount > 0 ? `残り${summary.openCount}` : ''
  ].filter(Boolean).join('・') || (summary.total > 0 ? '済み' : '')
}

export function checklistBadgeTitle(summary: ChecklistSummary): string {
  const today = summary.todayCount > 0 ? `（うち今日やる ${summary.todayCount}件）` : ''
  return `ToDoリスト: 繰り返しの項目 ${summary.repeatDone}/${summary.repeatTotal} 済み・まだの項目 ${summary.openCount}件${today}`
}

/** タスクIDごとのまとめ。ToDoリストのタスクだけを対象にする */
export function buildChecklistSummaries(todos: Todo[], subTasks: SubTask[]): Map<string, ChecklistSummary> {
  const listIds = new Set(todos.filter(isListTodo).map((todo) => todo.id))
  const byTodo = groupListItems(listIds, subTasks)
  const todayKey = toDateKey(new Date())
  return new Map([...listIds].map((id) => [id, summarizeChecklist(byTodo.get(id) ?? [], todayKey)]))
}

/** ToDoリストの項目を、タスクIDごとに並び順どおりにまとめる */
export function groupListItems(listIds: Set<string>, subTasks: SubTask[]): Map<string, SubTask[]> {
  const byTodo = new Map<string, SubTask[]>()
  for (const subTask of subTasks) {
    if (!listIds.has(subTask.todo_id)) continue
    const list = byTodo.get(subTask.todo_id)
    if (list) list.push(subTask)
    else byTodo.set(subTask.todo_id, [subTask])
  }
  for (const list of byTodo.values()) list.sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at))
  return byTodo
}

/**
 * 「今日やる」に出す項目の並び。繰り返しの項目（並び順どおり）→ 開始日が来たか期限が今日までのやること
 * （期限の早い順。期限のないものは後ろに並び順どおり）。
 * 済んだものも出す（チェックを外せるように）。繰り返さない項目は、今日済んだものだけ残す。
 */
export function todayItemsOf(items: SubTask[], todayKey: string = toDateKey(new Date())): SubTask[] {
  const repeat = items.filter((item) => item.recurrence)
  const scheduled = items
    .filter((item) => isTodayItem(item, todayKey)
      // 今日済ませたものも、今日やる分だったものは残す（チェックを外せるように）
      || (item.done && item.completed_at != null && toDateKey(new Date(item.completed_at)) === todayKey && isScheduledByToday(item, todayKey)))
    .sort((a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999'))
  return [...repeat, ...scheduled]
}

/** 使っている（完了・アーカイブでない）ToDoリスト */
export function isActiveList(todo: Pick<Todo, 'list_mode' | 'status'>): boolean {
  return Boolean(todo.list_mode) && todo.status !== 'done' && todo.status !== 'archived'
}

/**
 * 自分に関係する ToDoリストか（主担当・副担当・項目の担当のどれか）。
 * userId が null（デスクトップ版）なら、すべて自分のもの。
 */
export function isMyList(todo: Pick<Todo, 'assignee_id' | 'co_assignees'>, items: Array<Pick<SubTask, 'assignee_id'>>, userId: string | null): boolean {
  if (userId == null) return true
  return todo.assignee_id === userId
    || (todo.co_assignees ?? []).some((assignee) => assignee.user_id === userId)
    || items.some((item) => item.assignee_id === userId)
}

/** 自分がやる項目か（自分が担当、または担当なしで自分のリストの項目） */
export function isMyItem(item: Pick<SubTask, 'assignee_id'>, todo: Pick<Todo, 'assignee_id' | 'co_assignees'>, userId: string | null): boolean {
  if (userId == null) return true
  if (item.assignee_id != null) return item.assignee_id === userId
  return todo.assignee_id === userId || (todo.co_assignees ?? []).some((assignee) => assignee.user_id === userId)
}

export interface TodayListGroup {
  todo: Todo
  /** 今日やる項目（繰り返しの項目と、開始日が来たか期限が今日までのやること） */
  items: SubTask[]
}

/** 自分の「今日やること」を ToDoリストごとにまとめる。保留中のリストは入れない */
export function buildTodayGroups(todos: Todo[], itemsByTodo: Map<string, SubTask[]>, userId: string | null, todayKey: string = toDateKey(new Date())): TodayListGroup[] {
  return todos
    .filter((todo) => isActiveList(todo) && todo.status !== 'on_hold')
    .map((todo) => {
      const items = itemsByTodo.get(todo.id) ?? []
      return { todo, items: todayItemsOf(items.filter((item) => isMyItem(item, todo, userId)), todayKey) }
    })
    .filter((group) => group.items.length > 0)
}

/** 今日やる項目のうち、まだ済んでいない数 */
export function countRemaining(groups: TodayListGroup[]): number {
  return groups.reduce((sum, group) => sum + group.items.filter((item) => !item.done).length, 0)
}

/** 今日やることの区分け。毎日の項目・やることは「今日やる」、毎週は「今週の分」、毎月は「今月の分」、毎年は「今年の分」 */
export type TodaySection = 'today' | 'week' | 'month' | 'year'

export const TODAY_SECTION_LABEL: Record<TodaySection, { label: string; title: string }> = {
  today: { label: '今日やる', title: '毎日・平日の項目と、開始日が来たやること・期限が今日までのやること' },
  week: { label: '今週の分', title: '毎週の項目。戻る曜日の前日までにチェックすれば間に合います' },
  month: { label: '今月の分', title: '毎月の項目。戻る日の前日までにチェックすれば間に合います' },
  year: { label: '今年の分', title: '毎年の項目。戻る月日の前日までにチェックすれば間に合います' }
}

export const TODAY_SECTIONS: readonly TodaySection[] = ['today', 'week', 'month', 'year']

export function sectionOf(item: Pick<SubTask, 'recurrence'>): TodaySection {
  if (item.recurrence === 'weekly') return 'week'
  if (item.recurrence === 'monthly') return 'month'
  if (item.recurrence === 'yearly') return 'year'
  return 'today'
}

export interface TodayEntry {
  item: SubTask
  todo: Todo
}

/** 区分けの中の項目を、ToDoリストごとにまとめる（リストの小見出しを付けるため。並びはそのまま） */
export function groupEntriesByList(entries: TodayEntry[]): Array<{ todo: Todo; items: SubTask[] }> {
  const groups: Array<{ todo: Todo; items: SubTask[] }> = []
  for (const { item, todo } of entries) {
    const last = groups[groups.length - 1]
    if (last && last.todo.id === todo.id) last.items.push(item)
    else groups.push({ todo, items: [item] })
  }
  return groups
}

/** リストごとの今日やることを、区分けごとに並べ直す（リストの順・項目の順はそのまま） */
export function buildTodaySections(groups: TodayListGroup[]): Array<{ section: TodaySection; entries: TodayEntry[] }> {
  return TODAY_SECTIONS
    .map((section) => ({
      section,
      entries: groups.flatMap((group) => group.items.filter((item) => sectionOf(item) === section).map((item) => ({ item, todo: group.todo })))
    }))
    .filter((entry) => entry.entries.length > 0)
}
