import { useSyncExternalStore } from 'react'

// 休みの日（祝日）。読み込みは画面全体で1回だけにして、使っている所すべてに同じものを渡す

export interface OffDays {
  /** YYYY-MM-DD → 名前 */
  names: ReadonlyMap<string, string>
}

const NONE: OffDays = { names: new Map() }
let offDays = NONE
let holidaysAsked = false
const listeners = new Set<() => void>()

/** 祝日のライブラリは大きいので、使う画面が出てから読み込む */
function loadHolidays(): void {
  if (holidaysAsked) return
  holidaysAsked = true
  void import('@holiday-jp/holiday_jp')
    .then((module) => {
      const library = ((module as { default?: unknown }).default ?? module) as { holidays: Record<string, { name: string }> }
      offDays = { names: new Map(Object.entries(library.holidays).map(([date, holiday]) => [date, holiday.name])) }
      for (const listener of [...listeners]) listener()
    })
    .catch(() => {
      // 祝日が読めなくても土日だけで表示・計算する。次に使う画面が出たときに読み直す
      holidaysAsked = false
    })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  loadHolidays()
  return () => listeners.delete(listener)
}
const idle = (): (() => void) => () => undefined

/** 休みの日。needed が false のあいだは読み込まない */
export function useOffDays(needed = true): OffDays {
  return useSyncExternalStore(needed ? subscribe : idle, () => needed ? offDays : NONE)
}
