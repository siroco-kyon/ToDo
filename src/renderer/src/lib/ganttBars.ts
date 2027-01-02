// ガントのバーの日付・色・遅れの表し方（React 非依存）。画面（GanttView）と、共有用の書き出し（ganttShare）で同じものを使う
import type { SubTask, Todo, TodoStatus } from '../types'
import { diffCalendarDays, parseDateKey, type TimeScale } from './ganttScale'
import { behindDaysLabel, calculateSchedule, isBehindSchedule, isScheduleTracked, type ScheduleOptions } from './scheduleHealth'

export interface TodoBar {
  startDate: string
  endDate: string
}

export type ZoomMode = 'compact' | 'normal' | 'detail' | 'focus'
export const UNIT_WIDTH: Record<TimeScale, Record<ZoomMode, number>> = {
  day: { compact: 28, normal: 40, detail: 56, focus: 84 },
  week: { compact: 44, normal: 60, detail: 84, focus: 120 },
  month: { compact: 64, normal: 88, detail: 120, focus: 164 },
  year: { compact: 96, normal: 128, detail: 168, focus: 216 }
}
const WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土']

export function shortDateLabel(dateStr: string): string {
  const date = parseDateKey(dateStr)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

export function formatUnitLabels(unitStart: string, scale: TimeScale): { primaryLabel: string; secondaryLabel: string } {
  const date = parseDateKey(unitStart)
  if (scale === 'week') return { primaryLabel: `${date.getMonth() + 1}月`, secondaryLabel: `${date.getDate()}〜` }
  if (scale === 'month') return { primaryLabel: String(date.getFullYear()), secondaryLabel: String(date.getMonth() + 1) }
  if (scale === 'year') return { primaryLabel: String(date.getFullYear()), secondaryLabel: '年' }
  return { primaryLabel: WEEKDAY_LABELS[date.getDay()], secondaryLabel: shortDateLabel(unitStart) }
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function getTodoBar(todo: Todo): TodoBar | null {
  const start = todo.start_date?.slice(0, 10) ?? null
  const end = todo.due_date?.slice(0, 10) ?? null
  if (!start && !end) return null
  if (start && end) {
    return start <= end ? { startDate: start, endDate: end } : { startDate: end, endDate: start }
  }
  const singleDay = start ?? end!
  return { startDate: singleDay, endDate: singleDay }
}

function localDateKeyOf(iso: string | null, fallback: string): string {
  const date = iso ? new Date(iso) : null
  if (!date || Number.isNaN(date.getTime())) return fallback
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** ToDoリストは期限を持たずに続くので、開始日（なければ作った日）から今日まで（終えたリストは終えた日まで）のバーにする */
export function getListTodoBar(todo: Todo, todayKey: string): TodoBar {
  const start = todo.start_date?.slice(0, 10) ?? localDateKeyOf(todo.created_at, todayKey)
  // 期限のあるリストは期限まで、期限のないリストは今日まで（終えたリストは終えた日まで）
  const end = todo.status === 'done' ? localDateKeyOf(todo.completed_at, todayKey) : todo.due_date?.slice(0, 10) ?? todayKey
  return { startDate: start, endDate: start <= end ? end : start }
}

export function getSubTaskBar(subTask: SubTask): TodoBar | null {
  const start = subTask.start_date?.slice(0, 10) ?? null
  const end = subTask.due_date?.slice(0, 10) ?? null
  if (!start && !end) return null
  if (start && end) {
    return start <= end ? { startDate: start, endDate: end } : { startDate: end, endDate: start }
  }
  const singleDay = start ?? end!
  return { startDate: singleDay, endDate: singleDay }
}

export function intersectsRange(startDate: string, endDate: string, rangeStart: string, rangeEnd: string): boolean {
  return startDate <= rangeEnd && endDate >= rangeStart
}

/** バーに出す文字のおおよその幅（全角は約12px、半角は約7px） */
export function barTextWidth(text: string): number {
  return Array.from(text).reduce((sum, char) => sum + (char.charCodeAt(0) < 0x2000 ? 7 : 12), 0)
}

export type ScheduleHealthStatus = 'done' | 'future' | 'ahead' | 'onTrack' | 'behind' | 'overdue'

export interface ScheduleHealthInfo {
  status: ScheduleHealthStatus
  expectedProgress: number
  delta: number
  /** 予定より何日分遅れているか（先行しているときは負） */
  behindDays: number
  label: string
  /** バーに出す短い書き方（例: 2日遅れ・1日超過） */
  shortLabel?: string
  accent: string
  background: string
  text: string
}

// バーの塗り（--gantt-*）は、ライトでは明るい色にして、上に載せる名前（ライトでは濃い文字）を読めるようにする
export const STATUS_TONE: Record<TodoStatus, { background: string; border: string; text: string; fill: string; label: string }> = {
  not_started: { background: 'var(--gantt-bar-idle)', border: 'var(--slate-300)', text: 'var(--white)', fill: 'var(--c-647181)', label: '未着手' },
  on_hold: { background: 'var(--purple-800)', border: 'var(--purple-300)', text: 'var(--purple-50)', fill: 'var(--purple-400)', label: '保留中' },
  active: { background: 'var(--gantt-bar-active)', border: 'var(--indigo-300)', text: 'var(--white)', fill: 'var(--indigo-400)', label: '進行中' },
  done: { background: 'var(--gantt-bar-done)', border: 'var(--emerald-300)', text: 'var(--white)', fill: 'var(--emerald-400)', label: '完了' },
  archived: { background: 'var(--gantt-bar-archived)', border: 'var(--slate-400)', text: 'var(--slate-200)', fill: 'var(--slate-400)', label: 'アーカイブ' }
}
/** 進捗シグナルごとのバーの色（順調=青、遅れ=橙、期限超過=赤、完了=緑、開始前=灰） */
export const HEALTH_BAR_TONE: Record<ScheduleHealthStatus, { fill: string; track: string; border: string; text: string }> = {
  onTrack: { fill: 'var(--gantt-fill-blue)', track: 'color-mix(in srgb, var(--blue-900) 50.2%, transparent)', border: 'var(--blue-400)', text: 'var(--blue-50)' },
  ahead: { fill: 'var(--gantt-fill-blue)', track: 'color-mix(in srgb, var(--blue-900) 50.2%, transparent)', border: 'var(--blue-400)', text: 'var(--blue-50)' },
  behind: { fill: 'var(--gantt-fill-amber)', track: 'color-mix(in srgb, var(--amber-900) 50.2%, transparent)', border: 'var(--amber-400)', text: 'var(--amber-50)' },
  overdue: { fill: 'var(--gantt-fill-red)', track: 'color-mix(in srgb, var(--red-900) 50.2%, transparent)', border: 'var(--red-400)', text: 'var(--red-50)' },
  done: { fill: 'var(--gantt-fill-green)', track: 'color-mix(in srgb, var(--green-900) 50.2%, transparent)', border: 'var(--green-400)', text: 'var(--green-50)' },
  future: { fill: 'var(--gantt-fill-slate)', track: 'color-mix(in srgb, var(--slate-700) 50.2%, transparent)', border: 'var(--slate-400)', text: 'var(--slate-50)' }
}
/** 期限のないタスクのバー。期限のあるバーより目立たせない */
export const NO_DUE_BAR_TONE = { fill: 'color-mix(in srgb, var(--slate-400) 35%, transparent)', track: 'color-mix(in srgb, var(--slate-400) 10%, transparent)', border: 'var(--slate-400)', text: 'var(--c-edf2f7)' }
export const OVERDUE_HATCH = 'repeating-linear-gradient(135deg, color-mix(in srgb, var(--red-500) 45%, transparent) 0 4px, transparent 4px 8px)'
// 予定の進捗の計算は lib/scheduleHealth.ts と共有する（報告タブの「進捗の遅れ」と同じ判定にする）
export function getScheduleHealth(todo: Todo, todoBar: TodoBar | null, todayKey: string, options: ScheduleOptions): ScheduleHealthInfo | null {
  // アーカイブしたタスクは、表示していても遅れ・期限超過に数えない
  if (!todoBar || todo.status === 'archived') return null

  const progress = clamp(todo.status === 'done' ? 100 : todo.progress, 0, 100)
  const { expectedProgress, totalDays } = calculateSchedule(todoBar, todayKey, options)
  const delta = Math.round(progress - expectedProgress)
  // 予定との差を、期間の日数に換算する（例: 10日間のタスクで 25% 足りなければ 2.5日分の遅れ）
  const behindDays = ((expectedProgress - progress) / 100) * totalDays
  const daysOverdue = todo.status === 'done' || todayKey <= todoBar.endDate
    ? 0
    : diffCalendarDays(todayKey, todoBar.endDate)

  if (todo.status === 'done') {
    return { status: 'done', expectedProgress: 100, delta: 0, behindDays: 0, label: '完了', accent: 'var(--green-500)', background: 'var(--green-950)', text: 'var(--green-100)' }
  }
  // 期限のないタスク（開始日だけ）は、予定の進捗も遅れも出さない（1日だけのバーとして遅れに数えていた）
  if (!todo.due_date) return null

  if (daysOverdue > 0 && progress < 100) {
    return { status: 'overdue', expectedProgress, delta, behindDays, label: `期限を${daysOverdue}日超過`, shortLabel: `${daysOverdue}日超過`, accent: 'var(--red-500)', background: 'var(--red-950)', text: 'var(--red-200)' }
  }

  if (todayKey < todoBar.startDate && progress === 0) {
    return { status: 'future', expectedProgress, delta, behindDays, label: '開始前', accent: 'var(--slate-500)', background: 'var(--slate-900)', text: 'var(--slate-300)' }
  }

  // 遅れは、開始日と期限があり、保留中でないタスクだけ（報告・メンバーと同じ。lib/scheduleHealth の isScheduleTracked）
  if (isScheduleTracked(todo) && isBehindSchedule(expectedProgress, progress, behindDays, options.behindThresholdDays)) {
    return { status: 'behind', expectedProgress, delta, behindDays, label: behindDaysLabel(behindDays), shortLabel: behindDays < 1 ? '遅れ' : `${Math.round(behindDays)}日遅れ`, accent: 'var(--amber-500)', background: 'var(--amber-950)', text: 'var(--amber-200)' }
  }

  if (-behindDays >= options.behindThresholdDays) {
    return { status: 'ahead', expectedProgress, delta, behindDays, label: `約${Math.round(-behindDays)}日先行`, accent: 'var(--green-500)', background: 'var(--green-950)', text: 'var(--green-100)' }
  }

  return { status: 'onTrack', expectedProgress, delta, behindDays, label: '順調', accent: 'var(--sky-400)', background: 'var(--sky-950)', text: 'var(--sky-100)' }
}
