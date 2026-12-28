import type { Todo } from '../types'
import { toDateKey } from './dueDate'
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

export function timerStopNotice(saved: Todo): string {
  const seconds = saved.stopped_timer_seconds
  if (seconds === undefined) return ''
  return `。計測も止めました（${workDuration(Math.max(1, seconds))}）`
}
