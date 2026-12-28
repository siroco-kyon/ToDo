import { useEffect, useState } from 'react'
import type { OffDays } from '../../../../server/src/shared/recurrence-rule'

let loading: Promise<OffDays> | null = null

function loadPublicHolidays(): Promise<OffDays> {
  loading ??= import('@holiday-jp/holiday_jp').then((module) => {
    const library = ((module as { default?: unknown }).default ?? module) as { holidays: Record<string, unknown> }
    return new Set(Object.keys(library.holidays))
  })
  loading.catch(() => { loading = null })
  return loading
}

/** 日本の祝日（日付の集合）。needed のときだけ読み込み、読み終わるまでは null */
export function usePublicHolidays(needed: boolean): OffDays | null {
  const [holidays, setHolidays] = useState<OffDays | null>(null)
  useEffect(() => {
    if (!needed || holidays) return
    let cancelled = false
    void loadPublicHolidays().then((days) => { if (!cancelled) setHolidays(days) }, () => undefined)
    return () => { cancelled = true }
  }, [holidays, needed])
  return holidays
}
