// ガントの時間軸の計算。日付（YYYY-MM-DD）と、日・週・月・年の1マスのあいだを行き来する
export type TimeScale = 'day' | 'week' | 'month' | 'year'

export function parseDateKey(dateStr: string): Date {
  const [year, month, day] = dateStr.slice(0, 10).split('-').map(Number)
  return new Date(year, month - 1, day)
}

export function formatDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 開始を期限より後ろにしたときの、期限の行き先。バーごと動かしたときと同じに、期間の日数を保つ。後ろにしていなければ null */
export function dueAfterStart(start: string, before: { start: string | null; due: string | null }): string | null {
  if (!before.due || start <= before.due) return null
  const from = before.start && before.start < before.due ? before.start : before.due
  return addDays(before.due, diffCalendarDays(start, from))
}

/**
 * 「＋」で足すサブタスクの初めの日付。開始は今日か親の開始の遅いほう（今日のままだと、先に始まる親まで前へ動く）で、親の期限は過ぎない。
 * 親に期限がなければ、子の期限も空にする（入れると、親にも期限が付く）
 */
export function newSubTaskDates(parent: { start_date: string | null; due_date: string | null }, today: string): { startDate: string; dueDate: string } {
  const dueDate = parent.due_date?.slice(0, 10) ?? ''
  const from = parent.start_date?.slice(0, 10) ?? ''
  const startDate = from > today ? from : today
  return { startDate: dueDate && startDate > dueDate ? dueDate : startDate, dueDate }
}

export function addDays(dateStr: string, days: number): string {
  const date = parseDateKey(dateStr)
  date.setDate(date.getDate() + days)
  return formatDateKey(date)
}

function addMonths(dateStr: string, months: number): string {
  const date = parseDateKey(startOfMonth(dateStr))
  date.setMonth(date.getMonth() + months)
  return formatDateKey(date)
}

function addYears(dateStr: string, years: number): string {
  const date = parseDateKey(startOfYear(dateStr))
  date.setFullYear(date.getFullYear() + years)
  return formatDateKey(date)
}

function startOfMonth(dateStr: string): string {
  const date = parseDateKey(dateStr)
  date.setDate(1)
  return formatDateKey(date)
}

function endOfMonth(dateStr: string): string {
  const date = parseDateKey(dateStr)
  return formatDateKey(new Date(date.getFullYear(), date.getMonth() + 1, 0))
}

function startOfYear(dateStr: string): string {
  const date = parseDateKey(dateStr)
  return formatDateKey(new Date(date.getFullYear(), 0, 1))
}

function endOfYear(dateStr: string): string {
  const date = parseDateKey(dateStr)
  return formatDateKey(new Date(date.getFullYear(), 11, 31))
}

export function diffCalendarDays(dateStr: string, baseDateStr: string): number {
  return Math.round((parseDateKey(dateStr).getTime() - parseDateKey(baseDateStr).getTime()) / 86400000)
}

function diffCalendarMonths(dateStr: string, baseDateStr: string): number {
  const date = parseDateKey(dateStr)
  const base = parseDateKey(baseDateStr)
  return (date.getFullYear() - base.getFullYear()) * 12 + (date.getMonth() - base.getMonth())
}

function diffCalendarYears(dateStr: string, baseDateStr: string): number {
  return parseDateKey(dateStr).getFullYear() - parseDateKey(baseDateStr).getFullYear()
}

/** 週の始まり（月曜）。週単位の表示で使う */
function startOfWeek(dateStr: string): string {
  const date = parseDateKey(dateStr)
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7))
  return formatDateKey(date)
}

export function startOfUnit(dateStr: string, scale: TimeScale): string {
  if (scale === 'week') return startOfWeek(dateStr)
  if (scale === 'month') return startOfMonth(dateStr)
  if (scale === 'year') return startOfYear(dateStr)
  return dateStr.slice(0, 10)
}

export function endOfUnit(dateStr: string, scale: TimeScale): string {
  if (scale === 'week') return addDays(startOfWeek(dateStr), 6)
  if (scale === 'month') return endOfMonth(dateStr)
  if (scale === 'year') return endOfYear(dateStr)
  return dateStr.slice(0, 10)
}

export function addUnits(dateStr: string, scale: TimeScale, amount: number): string {
  if (scale === 'week') return addDays(dateStr, amount * 7)
  if (scale === 'month') return addMonths(dateStr, amount)
  if (scale === 'year') return addYears(dateStr, amount)
  return addDays(dateStr, amount)
}

export function diffUnits(dateStr: string, baseDateStr: string, scale: TimeScale): number {
  if (scale === 'week') return Math.round(diffCalendarDays(startOfWeek(dateStr), startOfWeek(baseDateStr)) / 7)
  if (scale === 'month') return diffCalendarMonths(startOfMonth(dateStr), startOfMonth(baseDateStr))
  if (scale === 'year') return diffCalendarYears(startOfYear(dateStr), startOfYear(baseDateStr))
  return diffCalendarDays(dateStr, baseDateStr)
}

/** 時間軸の左端から見た、その日の始まりの位置（マス数）。週・月・年では、マスの中を日数で割った所 */
export function unitPosition(dateStr: string, timelineStart: string, scale: TimeScale): number {
  const start = startOfUnit(dateStr, scale)
  const days = diffCalendarDays(endOfUnit(dateStr, scale), start) + 1
  return diffUnits(start, timelineStart, scale) + diffCalendarDays(dateStr, start) / days
}

/** 短い予定も見えて押せるように、これより細くしない */
const MIN_BAR_WIDTH = 8

/**
 * 開始日から期限までを描く位置（px）。時間軸の外にはみ出す分は切る。
 * dayInset は、日単位でマスの左右に空けるすき間。ほかの単位では1日が細いので 1px だけにし、日付の位置からずらさない
 */
export function barSpan(bar: { startDate: string; endDate: string }, axis: { start: string; scale: TimeScale; unitWidth: number; units: number }, dayInset: number): { left: number; width: number } {
  const inset = axis.scale === 'day' ? dayInset : 1
  const at = (date: string): number => Math.min(axis.units, Math.max(0, unitPosition(date, axis.start, axis.scale))) * axis.unitWidth
  const left = at(bar.startDate)
  const right = at(addDays(bar.endDate, 1))
  const width = Math.max(right - left - inset * 2, MIN_BAR_WIDTH)
  return { left: Math.min(left + inset, axis.units * axis.unitWidth - width), width }
}

/** 表示単位の分だけ日付を送る。移動先の月に同じ日がなければ、その月の末日にする */
export function shiftDateByScale(dateStr: string, scale: TimeScale, amount: number): string {
  if (scale === 'day' || scale === 'week') return addDays(dateStr, amount * (scale === 'week' ? 7 : 1))
  const date = parseDateKey(dateStr)
  const day = date.getDate()
  date.setMonth(date.getMonth() + (scale === 'year' ? amount * 12 : amount), 1)
  date.setDate(Math.min(day, parseDateKey(endOfMonth(formatDateKey(date))).getDate()))
  return formatDateKey(date)
}

/**
 * バーを表示単位で units 個分ドラッグしたときの開始日と期限。
 * 全体を動かすときは、開始日だけを月・年で送り、期限は同じ日数だけずらす。別々に送ると月の長さの違いで期間が変わり、サブタスクも付いてこない
 */
export function draggedDates(mode: 'move' | 'resizeStart' | 'resizeEnd', start: string, end: string, scale: TimeScale, units: number): { startDate: string; endDate: string } {
  if (mode === 'resizeStart') {
    const next = shiftDateByScale(start, scale, units)
    return { startDate: next > end ? end : next, endDate: end }
  }
  if (mode === 'resizeEnd') {
    const next = shiftDateByScale(end, scale, units)
    return { startDate: start, endDate: next < start ? start : next }
  }
  const startDate = shiftDateByScale(start, scale, units)
  return { startDate, endDate: addDays(end, diffCalendarDays(startDate, start)) }
}
