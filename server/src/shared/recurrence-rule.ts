// 繰り返しの細かい決まり（N週ごと・毎月の第○曜日・毎月の最終営業日）。サーバー版とデスクトップ版と画面で使う。
// Todos.recurrence は毎週・毎月のまま、決まりだけを Todos.recurrence_rule に入れる。
// 決まりを知らない古い版では、ふつうの毎週・毎月として動く。

export type RuleWeek = 1 | 2 | 3 | 4 | 'last'
export type RecurrenceRule =
  | { kind: 'weeks'; every: number; weekday: number }
  | { kind: 'nth'; week: RuleWeek; weekday: number }
  | { kind: 'last-workday' }

/** 土日のほかに休みとして数える日（祝日。休業日を足すときもここに混ぜて渡す）。Set や Map をそのまま渡せる */
export type OffDays = { has(dateKey: string): boolean }

export const RULE_WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const
export const RULE_WEEKS: readonly RuleWeek[] = [1, 2, 3, 4, 'last']
export const RULE_INTERVALS: readonly number[] = [2, 3, 4, 5, 6, 7, 8]

/** 列に入れる文字（weeks:2:3 = 2週ごと 水曜、nth:last:5 = 最終金曜、last-workday）。曜日は 0=日〜6=土 */
export function formatRecurrenceRule(rule: RecurrenceRule): string {
  if (rule.kind === 'weeks') return `weeks:${rule.every}:${rule.weekday}`
  if (rule.kind === 'nth') return `nth:${rule.week}:${rule.weekday}`
  return 'last-workday'
}

export function parseRecurrenceRule(value: unknown): RecurrenceRule | null {
  if (value === 'last-workday') return { kind: 'last-workday' }
  if (typeof value !== 'string') return null
  const weeks = /^weeks:([2-8]):([0-6])$/.exec(value)
  if (weeks) return { kind: 'weeks', every: Number(weeks[1]), weekday: Number(weeks[2]) }
  const nth = /^nth:([1-4]|last):([0-6])$/.exec(value)
  if (nth) return { kind: 'nth', week: nth[1] === 'last' ? 'last' : Number(nth[1]) as RuleWeek, weekday: Number(nth[2]) }
  return null
}

/** 決まりが乗る、もとの繰り返し */
export function ruleRecurrence(rule: RecurrenceRule): 'weekly' | 'monthly' {
  return rule.kind === 'weeks' ? 'weekly' : 'monthly'
}

/** その行で効いている決まり。もとの繰り返しと合わない決まり（古い版で種類だけ変えたときなど）は、ないものとして扱う */
export function activeRecurrenceRule(row: { recurrence?: string | null; recurrence_rule?: string | null }): RecurrenceRule | null {
  const rule = parseRecurrenceRule(row.recurrence_rule)
  return rule && ruleRecurrence(rule) === row.recurrence ? rule : null
}

/**
 * 保存する recurrence_rule。送られてこなかったときは、もとの繰り返しと合うあいだだけ今の値を残す。
 * 繰り返しなしなら決まりもなし。合わない・読めない値はエラーにする
 */
export function recurrenceRuleToSave(recurrence: string | null, requested: unknown, current: string | null = null): string | null {
  if (!recurrence || requested === null || requested === '') return null
  if (requested === undefined) return activeRecurrenceRule({ recurrence, recurrence_rule: current }) ? current : null
  const rule = parseRecurrenceRule(requested)
  if (!rule || ruleRecurrence(rule) !== recurrence) throw new Error('繰り返しの細かい指定が正しくありません。選び直してください')
  return formatRecurrenceRule(rule)
}

/** 例: 2週ごと 水曜、毎月 第2水曜、毎月 最終金曜、毎月 最終営業日 */
export function recurrenceRuleLabel(rule: RecurrenceRule): string {
  if (rule.kind === 'weeks') return `${rule.every}週ごと ${RULE_WEEKDAYS[rule.weekday]}曜`
  if (rule.kind === 'nth') return `毎月 ${rule.week === 'last' ? '最終' : `第${rule.week}`}${RULE_WEEKDAYS[rule.weekday]}曜`
  return '毎月 最終営業日'
}

const DAY = 86400000
const toTime = (dateKey: string): number => Date.parse(`${dateKey.slice(0, 10)}T00:00:00Z`)
const toKey = (time: number): string => new Date(time).toISOString().slice(0, 10)
const weekdayOf = (time: number): number => new Date(time).getUTCDay()

export function addDaysToKey(dateKey: string, days: number): string {
  return toKey(toTime(dateKey) + days * DAY)
}

export function daysBetweenKeys(from: string, to: string): number {
  return Math.round((toTime(to) - toTime(from)) / DAY)
}

export function lastDayOfMonth(dateKey: string): string {
  const [year, month] = dateKey.split('-').map(Number)
  return toKey(Date.UTC(year, month, 0))
}

/** dateKey の月の、決まりに当たる日 */
function occurrenceInMonth(dateKey: string, rule: Exclude<RecurrenceRule, { kind: 'weeks' }>, offDays: OffDays): string {
  const last = toTime(lastDayOfMonth(dateKey))
  if (rule.kind === 'last-workday') {
    for (let time = last; toKey(time).slice(0, 7) === dateKey.slice(0, 7); time -= DAY) {
      if (![0, 6].includes(weekdayOf(time)) && !offDays.has(toKey(time))) return toKey(time)
    }
    return toKey(last)
  }
  if (rule.week === 'last') return toKey(last - ((weekdayOf(last) - rule.weekday + 7) % 7) * DAY)
  const first = toTime(`${dateKey.slice(0, 7)}-01`)
  return toKey(first + ((rule.weekday - weekdayOf(first) + 7) % 7 + (rule.week - 1) * 7) * DAY)
}

/**
 * 決まりに当たる次の日（その日は含まない）。
 * N週ごとは、その日の週（月曜始まり）から N 週あとの曜日。毎月の決まりは、その日より後で最初に当たる日
 */
export function nextRuleDateKey(dateKey: string, rule: RecurrenceRule, offDays: OffDays): string {
  const key = dateKey.slice(0, 10)
  if (rule.kind === 'weeks') {
    const fromMonday = (weekday: number): number => (weekday + 6) % 7
    return addDaysToKey(key, rule.every * 7 + fromMonday(rule.weekday) - fromMonday(weekdayOf(toTime(key))))
  }
  const current = occurrenceInMonth(key, rule, offDays)
  return current > key ? current : occurrenceInMonth(addDaysToKey(lastDayOfMonth(key), 1), rule, offDays)
}

/** その日か、その後で最初に決まりに当たる日（最初の期限を合わせるのに使う） */
export function firstRuleDateKey(dateKey: string, rule: RecurrenceRule, offDays: OffDays): string {
  const key = dateKey.slice(0, 10)
  if (rule.kind === 'weeks') return addDaysToKey(key, (rule.weekday - weekdayOf(toTime(key)) + 7) % 7)
  return nextRuleDateKey(addDaysToKey(key, -1), rule, offDays)
}
