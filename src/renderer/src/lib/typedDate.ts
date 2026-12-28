import { toDateKey } from './dueDate'

/** 日付の欄で受け付ける範囲（2000〜2099年）の、実在する日付か。保存済みの期間も同じ範囲で確かめる */
export function isPeriodDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

/**
 * 続けて打った日付（2027/1/8・27/1/8・1/8・20270108）を読む。読めなければ null。
 * 年がなければ near（空なら今日）に近い年。期限だけは今日・開始日の遅い方以降で最初の年にする。
 */
export function readTypedDate(text: string, near: string, due?: { start: string | null; today?: string }): string | null {
  const match = /^(\d{4})()(\d{2})(\d{2})$/.exec(text) ?? /^(?:(\d{4})[/.-]?|(\d{2})[/.-])?(\d{1,2})[/.-](\d{1,2})$/.exec(text)
  if (!match) return null
  const [, fullYear, shortYear, month, day] = match
  const monthDay = month.padStart(2, '0') + '-' + day.padStart(2, '0')
  if (due && !fullYear && !shortYear) {
    const today = due.today ?? toDateKey(new Date())
    const start = due.start?.slice(0, 10)
    const base = isPeriodDate(start) && start > today ? start : today
    // 月日で年を決めてから実在を調べる。2/29 を次のうるう年まで送らない。
    const year = Number(base.slice(0, 4)) + (monthDay < base.slice(5) ? 1 : 0)
    const date = year + '-' + monthDay
    return isPeriodDate(date) ? date : null
  }
  const base = isPeriodDate(near) ? near : toDateKey(new Date())
  const baseYear = Number(base.slice(0, 4))
  const years = fullYear ? [Number(fullYear)] : shortYear ? [2000 + Number(shortYear)] : [baseYear, baseYear + 1, baseYear - 1]
  // 実在する年だけを先に選ぶと、2/29 が遠い年の予定になってしまう。
  const distance = (year: number): number =>
    Math.abs(Date.UTC(year, Number(month) - 1, Number(day)) - Date.parse(base))
  const year = years.sort((a, b) => distance(a) - distance(b))[0]
  const date = year + '-' + monthDay
  return isPeriodDate(date) ? date : null
}
