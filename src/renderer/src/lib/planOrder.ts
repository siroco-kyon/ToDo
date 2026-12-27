// 計画に入れた予定の並び（React 非依存）
import type { DailyPlanItem } from '../types'

type OrderedItem = Pick<DailyPlanItem, 'id' | 'scheduled_start' | 'lane' | 'sort_order'>

/** 時刻の早い順。時刻なしは後ろに、決めてある順番で並べる */
export function sortByTime<T extends OrderedItem>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const order = (a.sort_order ?? 0) - (b.sort_order ?? 0)
    if (!a.scheduled_start || !b.scheduled_start) return Number(!a.scheduled_start) - Number(!b.scheduled_start) || order
    return a.scheduled_start.localeCompare(b.scheduled_start) || (a.lane ?? 0) - (b.lane ?? 0) || order
  })
}

/** known（元の並び）で id より前にあったもののうち、order に残っているいちばん近いものの後ろへ入れる。なければ先頭 */
function insertBack(order: string[], known: string[], id: string): string[] {
  const before = known.slice(0, Math.max(0, known.indexOf(id))).filter((other) => order.includes(other))
  const at = before.length > 0 ? order.indexOf(before[before.length - 1]) + 1 : 0
  return [...order.slice(0, at), id, ...order.slice(at)]
}

/**
 * 時刻なしの予定の並びを覚える。known にあって今はないもの（外した・時刻を決めた）も元の場所に残すので、
 * 続けて操作したあとに、どの順で「元に戻す」を押しても元の並びになる
 */
export function rememberOrder(known: string[], items: OrderedItem[]): string[] {
  const now = sortByTime(items).filter((item) => !item.scheduled_start).map((item) => item.id)
  return known.filter((id) => !now.includes(id)).reduce((order, id) => insertBack(order, known, id), now)
}

/** 予定 id を元に戻したあとの、その日の並び。時刻なしなら覚えておいた場所へ入れ、ほかの予定は動かさない */
export function restoreOrder(items: OrderedItem[], known: string[], id: string): string[] {
  const sorted = sortByTime(items)
  if (sorted.find((item) => item.id === id)?.scheduled_start) return sorted.map((item) => item.id)
  const others = sorted.filter((item) => item.id !== id)
  const ids = (timed: boolean): string[] => others.filter((item) => Boolean(item.scheduled_start) === timed).map((item) => item.id)
  return [...ids(true), ...insertBack(ids(false), known, id)]
}

/** 外した予定を何度作り直しても、同じ予定の最新のIDだけをたどる。 */
export function planUndoHistory() {
  const renewed = new Map<string, string>()
  let pending = Promise.resolve()
  return {
    replace: (before: string, after: string) => { if (before !== after) renewed.set(before, after) },
    current: (id: string): string => {
      while (renewed.has(id)) id = renewed.get(id)!
      return id
    },
    // 戻した予定の採番を待ってから繰り越しを取り消す
    enqueue: (run: () => Promise<void>, failed: (error: unknown) => void): void => {
      pending = pending.then(run).catch(failed)
    }
  }
}
