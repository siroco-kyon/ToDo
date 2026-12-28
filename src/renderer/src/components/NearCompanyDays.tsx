import React from 'react'
import { useCompanyDays } from '../hooks/useOffDays'
import { nearCompanyDays, nearDayName, nearDayPeriod } from '../lib/companyDays'

/** 近い休業日・行事の1行。なければ何も出さない。within を 0 にすると、その日の分だけ */
export function NearCompanyDays({ from, today, within, style }: { from: string; today: string; within?: number; style?: React.CSSProperties }): React.JSX.Element | null {
  const days = nearCompanyDays(useCompanyDays(), from, within)
  if (days.length === 0) return null
  const text = days.map((day) => `${from === today ? `${nearDayPeriod(day, today)} ` : ''}${nearDayName(day)}`)
  return (
    <p
      aria-label="近い休業日・行事"
      title={text.join('\n')}
      style={{ margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'var(--font-note)', color: 'var(--slate-300)', ...style }}
    >
      {days.map((day) => (
        <span key={day.id} style={{ marginRight: 18 }}>
          {from === today && <span style={{ color: 'var(--slate-400)' }}>{nearDayPeriod(day, today)}　</span>}
          <span style={{ fontWeight: 600 }}>{nearDayName(day)}</span>
        </span>
      ))}
    </p>
  )
}
