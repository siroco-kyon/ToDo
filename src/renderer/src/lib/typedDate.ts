import { toDateKey } from './dueDate'

/** 日付の欄で受け付ける範囲（2000〜2099年）の、実在する日付か。保存済みの期間も同じ範囲で確かめる */
export function isPeriodDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

/**
 * 続けて打った日付（2027/1/8・27/1/8・1/8・20270108）を読む。読めなければ null。
 * 年がないときは、near（欄の今の日付。空なら今日）にいちばん近い年にする
 */
export function readTypedDate(text: string, near: string): string | null {
  const match = /^(\d{4})()(\d{2})(\d{2})$/.exec(text) ?? /^(?:(\d{4})[/.-]?|(\d{2})[/.-])?(\d{1,2})[/.-](\d{1,2})$/.exec(text)
  if (!match) return null
  const [, fullYear, shortYear, month, day] = match
  const base = isPeriodDate(near) ? near : toDateKey(new Date())
  const baseYear = Number(base.slice(0, 4))
  const years = fullYear ? [Number(fullYear)] : shortYear ? [2000 + Number(shortYear)] : [baseYear, baseYear + 1, baseYear - 1]
  // 実在する年だけを先に選ぶと、2/29 が遠い年の予定になってしまう。
  const distance = (year: number): number =>
    Math.abs(Date.UTC(year, Number(month) - 1, Number(day)) - Date.parse(base))
  const year = years.sort((a, b) => distance(a) - distance(b))[0]
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  return isPeriodDate(date) ? date : null
}
