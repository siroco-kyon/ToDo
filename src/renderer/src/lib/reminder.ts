// 「あとで知らせる」の候補と、日時の書き方（React 非依存）
import { formatShortDate, shiftDateKey, toDateKey } from './dueDate'

export interface ReminderChoice {
  label: string
  at: Date
}

export function dateTimeAt(dateKey: string, time: string): Date {
  const [year, month, day] = dateKey.split('-').map(Number)
  const [hour, minute] = time.split(':').map(Number)
  return new Date(year, month - 1, day, hour, minute)
}

const clock = (date: Date): string => `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`

/** 12/29 9:00 */
export function reminderTime(at: string | Date): string {
  const date = new Date(at)
  return `${formatShortDate(toDateKey(date))} ${clock(date)}`
}

/** 夕方は、もう過ぎていれば出さない */
export function reminderChoices(now = new Date()): ReminderChoice[] {
  const today = toDateKey(now)
  const hour = new Date(now.getTime() + 60 * 60 * 1000)
  hour.setSeconds(0, 0)
  return [
    { name: '1時間後', at: hour, time: clock(hour) },
    { name: '今日の夕方', at: dateTimeAt(today, '17:00'), time: '17:00' },
    { name: '明日の朝', at: dateTimeAt(shiftDateKey(today, 1), '09:00'), time: `${formatShortDate(shiftDateKey(today, 1), now)} 9:00` }
  ].filter((choice) => choice.at > now).map(({ name, at, time }) => ({ label: `${name}（${time}）`, at }))
}
