import type { WorkLogMonthRow } from '../../../../server/src/shared/worklog-months'
import { toCsv } from './csv'

// 作業時間の「月別」の表と CSV の組み立て（React 非依存）。集計は server/src/shared/worklog-months.ts

/** 一度に並べる月数 */
export const MONTHS_PER_PAGE = 6

/** 月ごとの秒数（months と同じ並び）と、その合計 */
interface MonthSeconds {
  seconds: number[]
  total: number
  /** 計測中のタスクを含む。今までの時間は、表示する側で足す */
  running: boolean
}

export interface MonthTaskRow extends MonthSeconds { todo_id: string; title: string }

export interface MonthCategoryRow extends MonthSeconds {
  /** '' はカテゴリなし */
  id: string
  name: string
  color: string | null
  tasks: MonthTaskRow[]
}

export interface MonthTable extends MonthSeconds {
  /** 古い順（YYYY-MM） */
  months: string[]
  /** 計測中の時間が入る列。この期間に入らなければ -1 */
  runningColumn: number
  /** 合計の多い順 */
  categories: MonthCategoryRow[]
  taskCount: number
}

export interface RunningWork {
  todo_id: string
  title: string
  category_id: string | null
  category_name: string | null
  category_color: string | null
  /** 始めた日の月 */
  month: string
  /** 今までの秒数。並びを決めるのにだけ使い、合計には足さない */
  elapsed: number
}

/** thisMonth から、その月を右端にして並べる月。page を1つ増やすと、前の6か月 */
export function monthPage(thisMonth: string, page: number): string[] {
  const [year, month] = thisMonth.split('-').map(Number)
  const last = year * 12 + month - 1 - page * MONTHS_PER_PAGE
  return Array.from({ length: MONTHS_PER_PAGE }, (_, index) => {
    const at = last - (MONTHS_PER_PAGE - 1) + index
    return `${Math.floor(at / 12)}-${String(at % 12 + 1).padStart(2, '0')}`
  })
}

/** 例: 2026年8月 */
export function monthName(month: string): string {
  return `${Number(month.slice(0, 4))}年${Number(month.slice(5))}月`
}

/** 隠しているタスクは、行だけでなく合計からも外す */
export function buildMonthTable(rows: WorkLogMonthRow[], months: string[], hiddenTodoIds: ReadonlySet<string>, running: RunningWork | null): MonthTable {
  const column = new Map(months.map((month, index) => [month, index]))
  const empty = (): MonthSeconds => ({ seconds: months.map(() => 0), total: 0, running: false })
  const table: MonthTable = { ...empty(), months, runningColumn: -1, categories: [], taskCount: 0 }
  const categories = new Map<string, MonthCategoryRow>()
  const tasks = new Map<string, { category: MonthCategoryRow; task: MonthTaskRow }>()
  const place = (row: Omit<WorkLogMonthRow, 'month' | 'duration_seconds'>): { category: MonthCategoryRow; task: MonthTaskRow } => {
    const known = tasks.get(row.todo_id)
    if (known) return known
    const id = row.category_name === null ? '' : row.category_id ?? ''
    let category = categories.get(id)
    if (!category) categories.set(id, category = { ...empty(), id, name: row.category_name ?? 'カテゴリなし', color: row.category_color, tasks: [] })
    const task: MonthTaskRow = { ...empty(), todo_id: row.todo_id, title: row.title }
    category.tasks.push(task)
    const added = { category, task }
    tasks.set(row.todo_id, added)
    return added
  }
  for (const row of rows) {
    const index = column.get(row.month)
    if (index === undefined || hiddenTodoIds.has(row.todo_id)) continue
    const { category, task } = place(row)
    for (const sum of [table, category, task]) {
      sum.seconds[index] += row.duration_seconds
      sum.total += row.duration_seconds
    }
  }
  const runningColumn = running && !hiddenTodoIds.has(running.todo_id) ? column.get(running.month) ?? -1 : -1
  if (running && runningColumn >= 0) {
    const { category, task } = place(running)
    table.runningColumn = runningColumn
    table.running = category.running = task.running = true
  }
  const weight = (row: MonthSeconds): number => row.total + (row.running ? running!.elapsed : 0)
  table.categories = [...categories.values()].sort((a, b) => weight(b) - weight(a) || a.name.localeCompare(b.name, 'ja'))
  for (const category of table.categories) category.tasks.sort((a, b) => weight(b) - weight(a) || a.title.localeCompare(b.title, 'ja'))
  table.taskCount = tasks.size
  return table
}

/**
 * 表に出ている月の CSV。1行に1タスクで、単位は分（設定から書き出す作業ログの CSV と同じ）。
 * マスごとに分に丸め、右の合計は丸めた数を足す（Excel で足し直しても必ず合う）。
 * 合計の行は入れない（列を足したときに2倍になるのを防ぐ）。elapsed は計測中のタスクの今までの秒数
 */
export function monthTableCsv(table: MonthTable, elapsed: number): string {
  return toCsv(
    ['カテゴリ', 'タスク', ...table.months.map((month) => `${month}(分)`), '合計(分)'],
    table.categories.flatMap((category) => category.tasks.map((task) => {
      const minutes = task.seconds.map((seconds, index) =>
        Math.round((seconds + (task.running && index === table.runningColumn ? elapsed : 0)) / 60))
      return [category.name, task.title, ...minutes, minutes.reduce((sum, value) => sum + value, 0)]
    }))
  )
}

export function monthCsvName(months: string[]): string {
  return `作業時間_月別_${months[0]}_${months[months.length - 1]}.csv`
}
