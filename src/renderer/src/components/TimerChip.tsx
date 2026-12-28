import React from 'react'
import { useElapsedSeconds } from '../hooks/useElapsedSeconds'
import { serverNow } from '../lib/serverClock'
import { timerWarning } from '../lib/workLog'
import { TimerDisplay } from './TimerDisplay'

/** 上の帯の計測中の表示。日をまたいだ・長すぎる計測は琥珀色にして、止め忘れに気づけるようにする。毎秒描き直すのはこの部品だけ */
export function TimerChip({ title, startTime, onOpen, onStop }: {
  /** 名前を出さないときは null */
  title: string | null
  startTime: string | null
  onOpen?: () => void
  onStop?: () => void
}): React.JSX.Element {
  const elapsed = useElapsedSeconds(startTime)
  const warning = timerWarning(startTime, serverNow())
  const color = warning ? 'var(--amber-300)' : 'var(--green-400)'
  const line = `1px solid ${warning ? 'var(--amber-700)' : 'var(--green-900)'}`
  const hint = warning ? '。止め忘れていたら、止めたあとに「時刻を直す」で直せます' : ''
  const time = <>{warning && <b>{warning}</b>}<TimerDisplay elapsedSeconds={elapsed} isRunning color={color} /></>
  return (
    <span data-timer-warning={warning ?? undefined} style={{ display: 'inline-flex', alignItems: 'center', fontSize: 'var(--font-caption)', color, background: warning ? 'var(--amber-950)' : 'var(--green-950)', border: line, borderRadius: 999, whiteSpace: 'nowrap', overflow: 'hidden' }}>
      {title && onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          title={`計測中: ${title}（押すとこのタスクを開きます）${hint}`}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 8px 5px 10px', background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', font: 'inherit', minHeight: 28 }}
        >
          <span aria-hidden="true">●</span>
          <span style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }}>{title}</span>
          {time}
        </button>
      ) : (
        <span title={hint.slice(1) || undefined} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 10px' }}>計測中{startTime && time}</span>
      )}
      {onStop && (
        <button
          type="button"
          onClick={onStop}
          aria-label="計測を止める"
          title="計測を止める"
          style={{ alignSelf: 'stretch', minWidth: 30, padding: '0 9px', background: 'transparent', border: 'none', borderLeft: line, color: 'inherit', cursor: 'pointer', fontSize: 'var(--font-note)' }}
        >
          ■
        </button>
      )}
    </span>
  )
}
