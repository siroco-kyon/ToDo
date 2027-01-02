export { normalizeDateKey } from '../shared/date-key'

export function getTodayKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

export function parseDateKey(dateStr: string): Date {
  const [year, month, day] = dateStr.slice(0, 10).split('-').map(Number)
  return new Date(year, month - 1, day)
}

export function diffCalendarDays(dateStr: string, baseDateStr: string): number {
  const diffMs = parseDateKey(dateStr).getTime() - parseDateKey(baseDateStr).getTime()
  return Math.round(diffMs / 86400000)
}

export function addDays(dateStr: string, days: number): string {
  const date = parseDateKey(dateStr)
  date.setDate(date.getDate() + days)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export { normalizeTimeKey, shiftTimeKey } from '../shared/plan-time'

/** 計測中の秒数。止めた記録と同じく始めた日に数えるので、windowStart より前に始めた計測は 0 */
export function clampRunningSeconds(startTime: string, windowStart: Date, now: Date): number {
  const startMs = new Date(startTime).getTime()
  if (startMs < windowStart.getTime()) return 0
  return Math.max(0, Math.floor((now.getTime() - startMs) / 1000))
}

export function average(values: number[]): number {
  if (values.length === 0) return 0
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
}

export function toMinutes(seconds: number): number {
  return Math.round(seconds / 60)
}

export function clampDependencyLagDays(value: number | null | undefined): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0
  return Math.max(0, Math.min(60, Math.round(value)))
}

export function clampProgress(value: number | null | undefined): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}
