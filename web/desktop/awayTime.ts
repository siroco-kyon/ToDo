import type { RunningState } from '@renderer/types'
import type { DesktopAway } from '../../src/shared/desktop'

// 聞くかどうかは、デスクトップ版が10秒の余裕で決める（away.ts）。時計合わせの差で食い違わないように、それより広く取る
const START_MARGIN_MS = 20000

/** デスクトップ版が見つけた空きが、いま画面に出ている計測の途中のものなら返す。時間を除いたあとや切り替えたあとの計測には当てはまらない */
export function awayForTimer(away: DesktopAway | null | undefined, running: RunningState | null, clockOffsetMs: number): DesktopAway | null {
  if (!away || !running) return null
  return Date.parse(running.start_time) - clockOffsetMs - away.from <= START_MARGIN_MS ? away : null
}

const midnight = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
const clock = (date: Date): string => `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`

function day(date: Date, now: Date): string {
  const days = Math.round((midnight(now) - midnight(date)) / 86400000)
  return days === 0 ? '今日' : days === 1 ? '昨日' : `${date.getMonth() + 1}/${date.getDate()}`
}

/** 13:05、昨日 18:00、12/24 18:00 */
export function clockLabel(time: number, now: number): string {
  const date = new Date(time)
  const label = day(date, new Date(now))
  return label === '今日' ? clock(date) : `${label} ${clock(date)}`
}

/** 13:05〜13:40（35分）、昨日 18:00〜今日 9:05（15時間5分） */
export function awayRangeLabel(away: DesktopAway, now: number): string {
  const from = new Date(away.from)
  const to = new Date(away.to)
  const end = midnight(from) === midnight(to) ? clock(to) : `${day(to, new Date(now))} ${clock(to)}`
  // 画面に出す時刻は分までなので、長さもその差にそろえる
  const minutes = Math.floor(away.to / 60000) - Math.floor(away.from / 60000)
  const hours = Math.floor(minutes / 60)
  const length = `${hours ? `${hours}時間` : ''}${minutes % 60 || !hours ? `${minutes % 60}分` : ''}`
  return `${clockLabel(away.from, now)}〜${end}（${length}）`
}
