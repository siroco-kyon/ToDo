// 会社の休業日と行事の表し方（React 非依存）。保存と検査は server/src/shared/company-days.ts
import type { CompanyDay } from '../../../../server/src/shared/company-days'
import { diffDays, parseDateOnly, shiftDateKey } from './dueDate'

export type { CompanyDay, CompanyDayInput, CompanyDayKind } from '../../../../server/src/shared/company-days'

/** 土日のほかに休みになる日 */
export interface OffDays {
  /** 祝日と休業日。YYYY-MM-DD → 名前（重なる日は「元日・年末年始休業」） */
  names: ReadonlyMap<string, string>
  /** このうち会社の休業日 */
  closed: ReadonlySet<string>
}

export function buildOffDays(holidays: ReadonlyMap<string, string>, days: readonly CompanyDay[]): OffDays {
  const names = new Map(holidays)
  const closed = new Set<string>()
  for (const day of days) {
    if (day.kind !== 'closed') continue
    for (let key = day.start_date; key <= day.end_date; key = shiftDateKey(key, 1)) {
      const before = names.get(key)
      names.set(key, before ? `${before}・${day.name}` : day.name)
      closed.add(key)
    }
  }
  return { names, closed }
}

/** 例: 12/31（木） */
function dateText(key: string): string {
  const date = parseDateOnly(key)
  return `${date.getMonth() + 1}/${date.getDate()}（${'日月火水木金土'[date.getDay()]}）`
}

/** 登録した日付の書き方（例: 12/31（木）〜1/3（日）・2027/5/1（土））。終わりは始まりから1年以内なので、年は始まりにだけ付ける */
export function companyDayPeriod(day: Pick<CompanyDay, 'start_date' | 'end_date'>, today: string): string {
  const year = day.start_date.slice(0, 4)
  const start = `${year === today.slice(0, 4) ? '' : `${year}/`}${dateText(day.start_date)}`
  return day.start_date === day.end_date ? start : `${start}〜${dateText(day.end_date)}`
}

/** 近い日の書き方（例: 今日・明日・12/31（木）〜1/3（日）・1/3（日）まで） */
export function nearDayPeriod(day: Pick<CompanyDay, 'start_date' | 'end_date'>, today: string): string {
  if (day.start_date < today) return day.end_date === today ? '今日まで' : `${dateText(day.end_date)}まで`
  const diff = diffDays(day.start_date, today)
  const start = diff === 0 ? '今日' : diff === 1 ? '明日' : dateText(day.start_date)
  return day.start_date === day.end_date ? start : `${start}〜${dateText(day.end_date)}`
}

/** 名前だけでは休みと分からない休業日には「休業日」を添える */
export function nearDayName(day: Pick<CompanyDay, 'kind' | 'name'>): string {
  return day.kind === 'closed' && !day.name.includes('休') ? `${day.name}（休業日）` : day.name
}

/** 「今日から7日以内」に入る日数 */
export const NEAR_DAYS = 7

/** from から within 日後までにかかる休業日と行事。始まりの早い順 */
export function nearCompanyDays(days: readonly CompanyDay[], from: string, within = NEAR_DAYS): CompanyDay[] {
  const to = shiftDateKey(from, within)
  return days.filter((day) => day.start_date <= to && day.end_date >= from)
    .sort((a, b) => a.start_date.localeCompare(b.start_date) || a.end_date.localeCompare(b.end_date))
}

/** 横に並べる名札。x は左端の位置、names は重なってまとめたものを含む */
export interface MarkLabel<T> { x: number; items: T[]; text: string; width: number }

/** 日付の順に並べた印に名札を付ける。前の名札に重なるものは「ほか1件」にまとめる */
export function layoutMarkLabels<T extends { x: number; name: string }>(marks: readonly T[], axisWidth: number, widthOf: (text: string) => number, maxWidth: number): MarkLabel<T>[] {
  const labels: MarkLabel<T>[] = []
  const place = (items: T[]): MarkLabel<T> => {
    const more = items.length > 1 ? ` ほか${items.length - 1}件` : ''
    const width = Math.min(widthOf(items[0].name), maxWidth) + widthOf(more)
    // 右端で切れるものは左へ寄せる
    return { x: Math.max(0, Math.min(items[0].x, axisWidth - width)), items, text: more, width }
  }
  for (const mark of [...marks].sort((a, b) => a.x - b.x)) {
    const last = labels[labels.length - 1]
    const next = place([mark])
    if (last && next.x < last.x + last.width) labels[labels.length - 1] = place([...last.items, mark])
    else labels.push(next)
  }
  return labels
}
