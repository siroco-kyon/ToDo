import React, { useMemo } from 'react'
import { useCompanyDays } from '../hooks/useOffDays'
import { companyDayPeriod, layoutMarkLabels, type CompanyDay, type MarkLabel } from '../lib/companyDays'
import { addDays, unitPosition, type TimeScale } from '../lib/ganttScale'

// 会社の行事（全停電・監査・出荷日など）の印。日付の見出しの下に名前、チャートに縦の点線を出す。行事が時間軸の中にあるときだけ出す

/** 名前を出す段の高さ（文字の大きさ 100% のとき） */
const LABEL_ROW_HEIGHT = 20
const LABEL_MAX_WIDTH = 150
const LINE = '1px dashed color-mix(in srgb, var(--slate-400) 70%, transparent)'

interface DayMark {
  name: string
  period: string
  /** 1日だけなら、その日の真ん中。期間なら、始まりの日の左端 */
  x: number
  /** 期間のときだけ。終わりの日の右端 */
  end: number | null
  /** 線を引く位置（期間は両端。時間軸の外の端には引かない） */
  lines: number[]
}
export interface GanttDayMarks {
  marks: DayMark[]
  labels: MarkLabel<DayMark>[]
  /** 名前の段の高さ。行事がなければ 0 */
  height: number
}

export function useGanttDayMarks(axis: { start: string; end: string; scale: TimeScale; unitWidth: number; width: number }, todayKey: string, textScale: number, textWidth: (text: string) => number): GanttDayMarks {
  const days = useCompanyDays()
  const { start, end, scale, unitWidth, width } = axis
  return useMemo(() => {
    const at = (date: string): number => unitPosition(date, start, scale) * unitWidth
    const marks = days.filter((day) => day.kind === 'event' && day.end_date >= start && day.start_date <= end).map((day: CompanyDay): DayMark => {
      const base = { name: day.name, period: companyDayPeriod(day, todayKey) }
      const left = at(day.start_date)
      const right = at(addDays(day.end_date, 1))
      if (day.start_date === day.end_date) return { ...base, x: (left + right) / 2, end: null, lines: [(left + right) / 2] }
      return {
        ...base, x: Math.max(left, 0), end: Math.min(right, width),
        lines: [...(day.start_date >= start ? [left] : []), ...(day.end_date <= end ? [right] : [])]
      }
    })
    const labelScale = Math.max(1, textScale)
    // 名札の左右の余白と線、文字の幅の見積もりのずれの分（16px）を足す
    const labels = layoutMarkLabels(marks, width, (text) => text ? textWidth(text) * labelScale + (text.startsWith(' ') ? 0 : 16) : 0, LABEL_MAX_WIDTH * labelScale)
    return { marks, labels, height: marks.length > 0 ? Math.round(LABEL_ROW_HEIGHT * labelScale) : 0 }
  }, [days, end, scale, start, textScale, textWidth, todayKey, unitWidth, width])
}

/** 日付の見出しの下に出す名前。親は position: relative で、下に height の余白を空けておく */
export function GanttDayMarkLabels({ marks, labels, height }: GanttDayMarks): React.JSX.Element | null {
  if (height === 0) return null
  return (
    <div role="group" aria-label="行事" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height, overflow: 'hidden' }}>
      {marks.map((mark, index) => mark.end !== null && (
        <span key={index} aria-hidden="true" style={{ position: 'absolute', bottom: 0, left: mark.x, width: mark.end - mark.x, height: 2, background: 'var(--slate-400)' }} />
      ))}
      {labels.map((label) => (
        <span
          key={label.x}
          title={label.items.map((item) => `${item.period} ${item.name}`).join('\n')}
          style={{ position: 'absolute', left: label.x, top: 0, width: label.width, height, boxSizing: 'border-box', padding: '0 6px', display: 'flex', alignItems: 'center', borderLeft: '1px solid var(--slate-400)', whiteSpace: 'pre', fontSize: 'var(--font-caption)', color: 'var(--slate-200)' }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label.items[0].name}</span>
          {label.text && <span style={{ flexShrink: 0, color: 'var(--slate-400)' }}>{label.text}</span>}
        </span>
      ))}
    </div>
  )
}

/** チャート全体に通す縦の点線。バーと文字の後ろに置く。左の表の下に入ったものは、行の境目から透けるので描かない */
export function GanttDayMarkLines({ marks, left, scrollLeft }: { marks: DayMark[]; left: number; scrollLeft: number }): React.JSX.Element {
  const lines = [...new Set(marks.flatMap((mark) => mark.lines.map(Math.round)))].filter((x) => x >= scrollLeft)
  return <>{lines.map((x) => <div key={x} aria-hidden="true" style={{ position: 'absolute', top: 0, bottom: 0, left: left + x, borderLeft: LINE, pointerEvents: 'none', zIndex: 1 }} />)}</>
}
