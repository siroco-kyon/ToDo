import type { Todo } from '../types'
import { diffDays, formatShortDate, toDateKey } from './dueDate'
import { formatMinutes } from './workHours'

export function workTime(iso: string): string {
  const date = new Date(iso)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export function workLogRange(log: { start_time: string; end_time: string }, includeDate: boolean): string {
  const start = toDateKey(new Date(log.start_time))
  const end = toDateKey(new Date(log.end_time))
  const label = (key: string) => key.replaceAll('-', '/') + ' '
  return `${includeDate ? label(start) : ''}${workTime(log.start_time)}–${start !== end ? label(end) : ''}${workTime(log.end_time)}`
}

/** 作業した時間。画面のどこでも「4時間15分」の形で出す */
export function workDuration(seconds: number): string {
  return seconds > 0 && seconds < 60 ? '1分未満' : formatMinutes(Math.round(seconds / 60))
}

/** 知らせに添える、記録した時間 */
export function recordedText(seconds: number): string {
  return seconds < 60 ? '1分未満' : `約${workDuration(seconds)}`
}

/** 計測したまま忘れていないかを確かめてほしい時間 */
const LONG_SECONDS = 8 * 3600

/** 日をまたいだ・8時間を超えた計測に添える一言。ふつうの計測は null */
export function timerWarning(startTime: string | null, now: number): string | null {
  if (!startTime) return null
  const days = -diffDays(toDateKey(new Date(startTime)), toDateKey(new Date(now)))
  if (days === 1) return '昨日から'
  if (days > 1) return `${formatShortDate(toDateKey(new Date(startTime)), new Date(now))}から`
  return (now - Date.parse(startTime)) / 1000 > LONG_SECONDS ? '長時間' : null
}

/** 完了などの知らせに続ける、止めた計測と、次に始められるタスク */
export function timerStopNotice(saved: Pick<Todo, 'stopped_timer_seconds' | 'next_ready'>): string {
  const seconds = saved.stopped_timer_seconds
  const next = saved.next_ready
  return (seconds === undefined ? '' : `。計測も止めました（${workDuration(Math.max(1, seconds))}）`)
    + (next ? `。次は「${next.title}」${next.count > 1 ? `ほか${next.count - 1}件` : ''}${next.from ? `（${formatShortDate(next.from)}から）` : ''}` : '')
}
