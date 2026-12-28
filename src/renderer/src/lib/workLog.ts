import type { Todo } from '../types'
import { toDateKey } from './dueDate'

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

export function timerStopNotice(saved: Todo): string {
  const seconds = saved.stopped_timer_seconds
  if (seconds === undefined) return ''
  return `。計測も止めました（${seconds < 60 ? '1分未満' : Math.round(seconds / 60) + '分'}）`
}
