import type { TimeScale } from './ganttScale'

/** ◀▶ の1回で送る量（日=1週、週=4週、月=3か月、年=1年） */
export const STEP_UNITS: Record<TimeScale, number> = { day: 7, week: 4, month: 3, year: 1 }

/** 伸ばせる期間の端（日付の欄で受け付ける範囲と同じ） */
export const PERIOD_START = '2000-01-01'
export const PERIOD_END = '2099-12-31'

/** バーがこれだけ見えていれば、見えていることにして動かさない */
const ENOUGH_BAR_WIDTH = 120

/**
 * バー（期限超過の斜線まで）を見せるために横へ送る位置。十分に見えていれば null。
 * 今日を含むバーは今日を左から 1/4 に置く。含まないバーは期限の側を見せる
 */
export function scrollLeftToShowBar({ visibleLeft, visibleWidth, barLeft, barRight, todayX }: {
  visibleLeft: number; visibleWidth: number; barLeft: number; barRight: number; todayX: number | null
}): number | null {
  if (visibleWidth <= 0) return null
  const shown = Math.min(barRight, visibleLeft + visibleWidth) - Math.max(barLeft, visibleLeft)
  if (shown >= Math.min(ENOUGH_BAR_WIDTH, barRight - barLeft, visibleWidth)) return null
  if (todayX !== null && todayX >= barLeft && todayX <= barRight) return Math.max(0, todayX - Math.round(visibleWidth / 4))
  const margin = Math.round(visibleWidth / 8)
  // 全体が入るバーは、近い側の端から出す。入らないバーは期限の側を見せる
  return barRight - barLeft <= visibleWidth - margin * 2 && barLeft < visibleLeft
    ? Math.max(0, barLeft - margin)
    : Math.max(0, barRight - visibleWidth + margin)
}

/** left まで送るのに足りない分のマス数。期間の端より先へ送るときに、前後へ伸ばす */
export function timelineRoom(left: number, visibleWidth: number, timelineWidth: number, unitWidth: number): { before: number; after: number } {
  return {
    before: left < 0 ? Math.ceil(-left / unitWidth) : 0,
    after: Math.max(0, Math.ceil((left + visibleWidth - timelineWidth) / unitWidth))
  }
}
