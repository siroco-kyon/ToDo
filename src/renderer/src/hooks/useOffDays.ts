import { useSyncExternalStore } from 'react'
import { buildOffDays, type CompanyDay, type OffDays } from '../lib/companyDays'
import { reload } from '../lib/lazyView'

// 休みの日（祝日と会社の休業日）と、会社の行事。
// 読み込みは画面全体で1回だけにし、ほかの人が登録・変更したら、使っている所すべてに伝わる

const NO_HOLIDAYS: ReadonlyMap<string, string> = new Map()
/** まだ読めていない */
export const NO_DAYS: readonly CompanyDay[] = []
const NO_OFF_DAYS: OffDays = buildOffDays(NO_HOLIDAYS, NO_DAYS)

let holidays = NO_HOLIDAYS
let companyDays = NO_DAYS
let offDays = NO_OFF_DAYS
const listeners = new Set<() => void>()

function publish(): void {
  offDays = buildOffDays(holidays, companyDays)
  for (const listener of [...listeners]) listener()
}

let holidaysAsked = false
/** 読めなかったときの失敗。Chrome は失敗を覚えるので、次は別の URL で読む（lib/lazyView.ts） */
let holidaysError: unknown = null
const importHolidays = () => import('../lib/holidayNames')
/** 祝日のライブラリは大きいので、使う画面が出てから読み込む */
function loadHolidays(): void {
  if (holidaysAsked) return
  holidaysAsked = true
  const loading = holidaysError ? reload(importHolidays, holidaysError) : importHolidays()
  holidaysError = null
  void loading
    .then((module) => {
      holidays = module.holidayNames
      publish()
    })
    .catch((error: unknown) => {
      // 祝日が読めなくても、土日と休業日だけで表示・計算する。つながったときか、次に使う画面が出たときに読み直す
      holidaysAsked = false
      holidaysError = error
    })
}

let watching = false
let request = 0
export function loadCompanyDays(): void {
  const current = ++request
  void window.api.companyDayList().then((days) => {
    if (current !== request) return
    companyDays = days
    publish()
  }, () => { /* 読めなくても、土日と祝日で表示・計算する。つながったとき（下の 'todo'）に読み直す */ })
}
function watchCompanyDays(): void {
  if (!watching) {
    watching = true
    window.api.onDataChanged((scope) => {
      if (scope === 'calendar' || (scope === 'todo' && companyDays === NO_DAYS)) loadCompanyDays()
      if (scope === 'todo' && holidaysError) loadHolidays()
    })
  } else if (companyDays !== NO_DAYS) return
  loadCompanyDays()
}

function subscribeCompanyDays(listener: () => void): () => void {
  listeners.add(listener)
  watchCompanyDays()
  return () => listeners.delete(listener)
}
function subscribeOffDays(listener: () => void): () => void {
  loadHolidays()
  return subscribeCompanyDays(listener)
}
const idle = (): (() => void) => () => undefined

/** 祝日と休業日。needed が false のあいだは読み込まない */
export function useOffDays(needed = true): OffDays {
  return useSyncExternalStore(needed ? subscribeOffDays : idle, () => needed ? offDays : NO_OFF_DAYS)
}

/** 繰り返しの予告に使う休みの日。祝日と休業日の両方を読み終わるまでは null（途中の日付を見せない） */
export function useRecurrenceOffDays(needed: boolean): ReadonlyMap<string, string> | null {
  const { names } = useOffDays(needed)
  return needed && holidays !== NO_HOLIDAYS && companyDays !== NO_DAYS ? names : null
}

/** 登録してある休業日と行事（始まりの早い順）。読めるまでは NO_DAYS */
export function useCompanyDays(): readonly CompanyDay[] {
  return useSyncExternalStore(subscribeCompanyDays, () => companyDays)
}
