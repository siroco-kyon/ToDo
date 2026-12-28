import React from 'react'
import { useElapsedSeconds } from '../hooks/useElapsedSeconds'

interface Props {
  elapsedSeconds: number
  isRunning: boolean
  color?: string
}

export function TimerDisplay({ elapsedSeconds, isRunning, color }: Props): React.JSX.Element {
  const h = Math.floor(elapsedSeconds / 3600)
  const m = Math.floor((elapsedSeconds % 3600) / 60)
  const s = elapsedSeconds % 60

  const formatted = h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`

  return (
    <span
      aria-label="計測時間"
      data-running={isRunning}
      style={{
        fontFamily: 'monospace',
        fontSize: 'var(--font-title)',
        color: color ?? (isRunning ? 'var(--green-400)' : 'var(--slate-400)'),
        fontWeight: isRunning ? 'bold' : 'normal'
      }}
    >
      {formatted}
    </span>
  )
}

/** 計測中の時間。毎秒描き直すのはこの部品だけ */
export function RunningTimerDisplay({ startTime }: { startTime: string | null }): React.JSX.Element {
  return <TimerDisplay elapsedSeconds={useElapsedSeconds(startTime)} isRunning />
}
