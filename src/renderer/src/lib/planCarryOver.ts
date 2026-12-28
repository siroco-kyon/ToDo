import { formatShortDate, parseDateOnly, shiftDateKey } from './dueDate'

/** 繰り越す元を探してさかのぼる日数。年末年始や大型連休をまたいでも、休みの前の日に届く長さにする */
export const CARRY_OVER_LOOKBACK_DAYS = 14

/** 土日か、祝日・休業日か。names は祝日と休業日（YYYY-MM-DD → 名前） */
export function isRestDay(dateKey: string, names: ReadonlyMap<string, string>): boolean {
  return [0, 6].includes(parseDateOnly(dateKey).getDay()) || names.has(dateKey)
}

/**
 * 計画の日付より前で、予定がいちばん新しくある日の予定を集める（月曜なら金曜。土日や休みで計画のない日は飛ばす）。
 * その日が休みの日なら、その前の、予定のある稼働日の分まで続けて集める（休みの前の日に「→」で1件だけ移すと、
 * 移した先の休みの日だけを見て、ほかのやり残しが抜けていた）。並びは新しい日から。1件もなければ空
 */
export async function findPreviousPlans<T>(
  planDate: string,
  loadItems: (dateKey: string) => Promise<T[]>,
  isRest: (dateKey: string) => boolean,
  lookbackDays = CARRY_OVER_LOOKBACK_DAYS
): Promise<T[]> {
  const found: T[] = []
  for (let days = 1; days <= lookbackDays; days += 1) {
    const dateKey = shiftDateKey(planDate, -days)
    const items = await loadItems(dateKey)
    found.push(...items)
    if (items.length > 0 && !isRest(dateKey)) break
  }
  return found
}

/** 「前回の残り」の見出しに添える文（例: 12/25（金）の予定から・12/25（金）・12/26（土）の予定から・12/25（金）〜12/27（日）の予定から） */
export function carryOverNote(dateKeys: readonly string[]): string {
  const days = [...new Set(dateKeys)].sort().map((key) => `${formatShortDate(key)}（${'日月火水木金土'[parseDateOnly(key).getDay()]}）`)
  if (days.length === 0) return ''
  return `${days.length > 2 ? `${days[0]}〜${days[days.length - 1]}` : days.join('・')}の予定から`
}
