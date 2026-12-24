import React, { useState } from 'react'
import type { RunningState } from '@renderer/types'
import { serverClockOffset } from '@renderer/lib/serverClock'
import type { DesktopAway } from '../../src/shared/desktop'
import { cutDesktopTimer } from '../lib/client'
import { awayRangeLabel, clockLabel } from './awayTime'

interface Props {
  away: DesktopAway
  running: RunningState
  userId: string
  connected: boolean
  compact: boolean
  onAnswered: (message: string) => void
}

/** 計測したまま操作がなかった時間を、作業時間に入れるか聞く */
export function AwayQuestion({ away, running, userId, connected, compact, onAnswered }: Props): React.JSX.Element {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const now = Date.now()
  const from = clockLabel(away.from, now)
  const to = clockLabel(away.to, now)
  const answer = async (choice: 'cut' | 'keep' | 'stop'): Promise<void> => {
    if (pending) return
    setPending(true)
    setError('')
    try {
      // 止めたあとは聞けない。席に戻ってすぐ押したときのために、まだ聞いていない時間がないか確かめる
      if (choice === 'stop' && (await window.desktop?.getContext())?.away?.more) {
        throw new Error('ほかにも操作がなかった時間があります。先に、この時間を含めるか選んでください')
      }
      if (choice !== 'keep') {
        const serverTime = (time: number): string => new Date(time + serverClockOffset()).toISOString()
        await cutDesktopTimer(userId, running, { from: serverTime(away.from), to: serverTime(away.to), resume: choice === 'cut' })
      }
      await window.desktop?.answerAway?.(away.from)
      onAnswered(choice === 'cut' ? `${from}までを記録し、${to}から計測を続けています`
        : choice === 'stop' ? `${from}〜${to}を除いて記録し、計測を止めました` : '')
    } catch (err) {
      setError(err instanceof Error ? err.message : '記録できませんでした。もう一度お試しください。')
      setPending(false)
    }
  }
  const Message = compact ? 'p' : 'div'
  const message = error ? <Message className="message error" role="alert">{error}</Message>
    : !connected ? <Message className="message" role="status">再接続中です。つながると除けます</Message> : null
  return <div className="away-question" role="group" aria-label="操作がなかった時間の扱い">
    {/* 小さい窓では行が足りないので、知らせは質問の代わりに出す */}
    {compact && message ? message
      : <p><strong>{awayRangeLabel(away, now)}</strong>{compact ? (away.closed ? ' HAKOBI 未起動' : ' 操作なし')
        : `は${away.closed ? ' HAKOBI が動いていませんでした' : '操作がありませんでした'}。作業時間に含めますか？`}</p>}
    <div className="primary-actions">
      <button className="primary" title={`${from}までを記録し、${to}から計測を続けます`} disabled={pending || !connected} onClick={() => void answer('cut')}>この時間を除く</button>
      <button title="計測は変えません" disabled={pending} onClick={() => void answer('keep')}>含める</button>
      {!away.more && <button title={`${from}〜${to}を除いて記録し、計測を止めます`} disabled={pending || !connected} onClick={() => void answer('stop')}>除いて止める</button>}
    </div>
    {!compact && message}
  </div>
}
