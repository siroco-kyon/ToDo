import { shiftDateKey } from './dueDate'

/** 繰り越す元を探してさかのぼる日数。年末年始や大型連休をまたいでも、休みの前の日に届く長さにする */
export const CARRY_OVER_LOOKBACK_DAYS = 14

/**
 * 計画の日付より前で、予定がいちばん新しくある日を探す（月曜なら金曜。土日や休みで計画のない日は飛ばす）。
 * 予定のある日が見つかったところで止める。見つからなければ null
 */
export async function findPreviousPlannedDay<T>(
  planDate: string,
  loadItems: (dateKey: string) => Promise<T[]>,
  lookbackDays = CARRY_OVER_LOOKBACK_DAYS
): Promise<{ dateKey: string; items: T[] } | null> {
  for (let days = 1; days <= lookbackDays; days += 1) {
    const dateKey = shiftDateKey(planDate, -days)
    const items = await loadItems(dateKey)
    if (items.length > 0) return { dateKey, items }
  }
  return null
}
