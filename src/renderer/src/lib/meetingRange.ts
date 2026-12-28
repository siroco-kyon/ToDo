import { isoToDateKey, shiftDateKey, toDateKey } from './dueDate'

// 定例モードで見る期間（React 非依存）。
// 報告タブの期間（直近7日・今週など）のままだと、前回の定例当日の報告や、1回飛んだときの報告が「報告なし」になる

/** 前回がこれより前なら、ここまでにする（読み込みが重くなるため） */
const MAX_DAYS_BACK = 60

export interface ReportPeriod {
  from: string
  to: string
  /** from の日のうち、この時刻より後だけを入れる（前回の定例を始めた時刻。前回までに報告した分は数えない） */
  since?: number
}

/** 期間の初めと前回の定例のうち、早いほうから。期間の初めのほうが早ければ、渡した期間をそのまま返す */
export function meetingPeriod(range: ReportPeriod, previousAt: number | null, todayKey: string): ReportPeriod {
  if (previousAt == null) return range
  const previousKey = toDateKey(new Date(previousAt))
  const oldest = shiftDateKey(todayKey, -MAX_DAYS_BACK)
  const from = previousKey < oldest ? oldest : previousKey
  if (from >= range.from) return range
  return { from, to: range.to, ...(from === previousKey ? { since: previousAt } : {}) }
}

export function isAfterPeriodStart(iso: string, period: ReportPeriod): boolean {
  return isoToDateKey(iso) >= period.from && (period.since == null || Date.parse(iso) > period.since)
}

export function isInPeriod(iso: string, period: ReportPeriod): boolean {
  return isAfterPeriodStart(iso, period) && isoToDateKey(iso) <= period.to
}
