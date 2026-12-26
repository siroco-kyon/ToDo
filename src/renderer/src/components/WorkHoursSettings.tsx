import React, { useEffect, useRef, useState } from 'react'
import { WORK_HOURS_SETTING, isValidWorkHours, parseWorkHours, type WorkHours } from '../lib/workHours'

/** 設定の「勤務時間」。計画の「空き」を数えるのに使う */
export function WorkHoursSettings({ onShowToast }: { onShowToast: (message: string, type?: 'success' | 'error') => void }): React.JSX.Element {
  const [hours, setHours] = useState<WorkHours | null>(null)
  const [failed, setFailed] = useState(false)
  const saved = useRef('')
  useEffect(() => {
    let active = true
    window.api.settingsGet(WORK_HOURS_SETTING).then((raw) => {
      if (!active) return
      const loaded = parseWorkHours(raw)
      setHours(loaded)
      saved.current = JSON.stringify(loaded)
    }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [])

  const valid = isValidWorkHours(hours)
  const save = async (): Promise<void> => {
    const next = JSON.stringify(hours)
    const before = saved.current
    if (!valid || next === before) return
    saved.current = next
    try {
      await window.api.settingsSet(WORK_HOURS_SETTING, next)
      window.dispatchEvent(new Event(WORK_HOURS_SETTING))
      onShowToast('勤務時間を保存しました')
    } catch (error) {
      if (saved.current === next) saved.current = before
      onShowToast(error instanceof Error ? error.message : '勤務時間を保存できませんでした', 'error')
    }
  }
  // 欄にいるまま設定を閉じると onBlur が来ないので、閉じるときにも保存する
  const saveRef = useRef(save)
  saveRef.current = save
  useEffect(() => () => void saveRef.current(), [])
  if (!hours) return <p style={noteStyle}>{failed ? '勤務時間を読み込めませんでした。設定を開き直してください' : '読み込み中…'}</p>

  const field = (key: keyof WorkHours, label: string): React.JSX.Element => (
    <input type="time" step={900} aria-label={label} aria-invalid={!valid || undefined} value={hours[key]}
      onChange={(event) => setHours({ ...hours, [key]: event.target.value })} onBlur={() => void save()}
      style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid var(--slate-700)', background: 'var(--slate-900)', color: 'var(--slate-200)', fontSize: 'var(--font-note)' }} />
  )
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 24px', fontSize: 'var(--font-note)', color: 'var(--slate-300)' }}>
        <span style={rangeStyle}>勤務 {field('from', '勤務の始まり')} 〜 {field('to', '勤務の終わり')}</span>
        <span style={rangeStyle}>昼休み {field('breakFrom', '昼休みの始まり')} 〜 {field('breakTo', '昼休みの終わり')}</span>
      </div>
      {!valid && <p role="alert" style={{ ...noteStyle, color: 'var(--red-300)' }}>終わりの時刻を、始まりより後にしてください（昼休みがないときは同じ時刻にします）</p>}
    </>
  )
}

const rangeStyle: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 6 }
const noteStyle: React.CSSProperties = { margin: '8px 0 0', fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }
