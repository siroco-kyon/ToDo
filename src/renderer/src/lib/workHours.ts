// 計画の「残り」を数えるための勤務時間（人ごとの設定。React 非依存）
import { toDateKey } from './dueDate'

/** 時刻は '09:00' の形。昼休みは始まりと終わりが同じなら「なし」 */
export interface WorkHours {
  from: string
  to: string
  breakFrom: string
  breakTo: string
}

/** 人ごとに覚える設定のキー（チーム用ではサーバーに保存し、別のPCでも同じになる） */
export const WORK_HOURS_SETTING = 'workHours'
export const DEFAULT_WORK_HOURS: WorkHours = { from: '09:00', to: '18:00', breakFrom: '12:00', breakTo: '13:00' }

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/
const minutesOf = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5))

/** 保存できる組み合わせか（終わりが始まりより後） */
export function isValidWorkHours(value: Partial<WorkHours> | null | undefined): value is WorkHours {
  return Boolean(value) && [value!.from, value!.to, value!.breakFrom, value!.breakTo].every((clock) => typeof clock === 'string' && CLOCK.test(clock))
    && value!.from! < value!.to! && value!.breakFrom! <= value!.breakTo!
}

export function parseWorkHours(raw: string | null | undefined): WorkHours {
  try {
    const value = JSON.parse(raw ?? 'null') as Partial<WorkHours> | null
    if (isValidWorkHours(value)) return { from: value.from, to: value.to, breakFrom: value.breakFrom, breakTo: value.breakTo }
  } catch { /* 読めない値は初期値にする */ }
  return DEFAULT_WORK_HOURS
}

/**
 * その日にこれから使える時間（分）。今日は今から勤務の終わりまで、先の日は1日分で、昼休みは除く。
 * 過ぎた日と、勤務の終わりを過ぎた今日は null
 */
export function workMinutesLeft(hours: WorkHours, date: string, now: Date): number | null {
  const today = toDateKey(now)
  if (date < today) return null
  const end = minutesOf(hours.to)
  const start = date === today ? Math.max(minutesOf(hours.from), now.getHours() * 60 + now.getMinutes()) : minutesOf(hours.from)
  if (start >= end) return null
  const rest = Math.max(0, Math.min(end, minutesOf(hours.breakTo)) - Math.max(start, minutesOf(hours.breakFrom)))
  return end - start - rest
}

export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  if (hours === 0) return `${mins}分`
  if (mins === 0) return `${hours}時間`
  return `${hours}時間${mins}分`
}

/** 終わっていない予定の見積もりの合計（分）と、見積もりのない件数 */
export function planLoad(items: Array<{ done: boolean; minutes: number | null }>): { minutes: number; unestimated: number } {
  const open = items.filter((item) => !item.done)
  return {
    minutes: open.reduce((sum, item) => sum + (item.minutes ?? 0), 0),
    unestimated: open.filter((item) => item.minutes == null).length
  }
}
